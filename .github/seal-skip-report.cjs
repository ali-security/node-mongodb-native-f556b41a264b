'use strict';
// Sealed-build helper, preloaded with NODE_OPTIONS=--require on the test steps.
// It changes no test and no runner option: inside the mocha process it listens to the
// runner's pass/fail/pending events and, after mocha's own epilogue, prints every
// skipped (pending) test grouped by its skip reason plus a final count line, so the
// skip report and the test totals are the last lines of the job log.
const path = require('path');

const argv = process.argv.slice(1).join(' ');
const inMocha = /node_modules[\\/](mocha[\\/](bin|lib)|\.bin[\\/]_?mocha)/.test(argv);

if (inMocha && !global.__sealSkipReport) {
  global.__sealSkipReport = true;
  let Runner;
  try {
    Runner = require(require.resolve('mocha/lib/runner', { paths: [process.cwd()] }));
  } catch {
    Runner = null;
  }
  if (Runner) patch(Runner);
}

function stripAnsi(s) {
  // eslint-disable-next-line no-control-regex
  return String(s).replace(/\u001b\[[0-9;]*m/g, '');
}

function clip(s, n) {
  s = stripAnsi(s).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function skipCondition(src) {
  if (typeof src !== 'string' || !/\.skip\(/.test(src)) return null;
  const m = src.match(/if\s*\(([\s\S]{0,200}?)\)\s*\{?[^{}]{0,200}?\.skip\(\)/);
  return m ? `runtime this.skip() when (${clip(m[1], 160)})` : null;
}

function reasonOf(test) {
  if (typeof test.skipReason === 'string' && test.skipReason.length) return clip(test.skipReason, 220);
  if (test.metadata && typeof test.metadata.skipReason === 'string') {
    return clip(test.metadata.skipReason, 220);
  }
  const fromBody = skipCondition(test.fn && test.fn.toString());
  if (fromBody) return fromBody;
  for (let s = test.parent; s; s = s.parent) {
    const hooks = [].concat(s._beforeEach || [], s._beforeAll || []);
    for (const h of hooks) {
      const src = h.fn && h.fn.toString();
      if (src && src.includes('failedFilter')) continue; // the shared metadata-filter hook
      const c = skipCondition(src);
      if (c) return `${c} [in hook of "${clip(s.title, 60)}"]`;
    }
  }
  const req = test.metadata && test.metadata.requires;
  if (req && Object.keys(req).length) {
    return `metadata requires ${clip(require('util').inspect(req, { depth: 5, breakLength: Infinity }), 160)} not met by this leg`;
  }
  for (let s = test.parent; s; s = s.parent) {
    if (s.pending) return 'describe.skip()/xdescribe in upstream source (disabled upstream)';
  }
  return 'it.skip()/xit or bare it() without body in upstream source (disabled upstream)';
}

// Categories, checked in order. `note` explains why the environment cannot / need not supply it.
const CATEGORIES = [
  {
    name: 'EXTERNAL: CSFLE cloud KMS credentials',
    re: /FLE kms credentials|CSFLE is not set for this environment|KMS JSON response|on-demand credentials/,
    note: 'clientSideEncryption is enabled only when all 7 FLE_AWS_*/FLE_AZURE_*/FLE_GCP_* secrets are set (test/csfle-kms-providers.ts kmsCredentialsPresent); upstream pulls live AWS/Azure/GCP KMS accounts from MongoDB\'s private vault (drivers-evergreen-tools csfle/setup-secrets.sh) - no public substitute exists'
  },
  {
    name: 'EXTERNAL: MONGODB-AWS auth environment',
    re: /MONGODB-AWS|AWS auth testing environment/,
    note: 'needs a real AWS IAM/EC2/ECS/Lambda identity; upstream runs them only in dedicated Evergreen aws-auth variants with MongoDB\'s AWS account'
  },
  {
    name: 'EXTERNAL: OIDC identity providers',
    re: /OIDC|ENVIRONMENT !== 'test'|isOIDC/,
    note: 'needs MongoDB\'s OIDC test IdP / Azure / GCP / k8s workload identities; upstream runs them only in dedicated Evergreen OIDC variants'
  },
  {
    name: 'COVERED ON OTHER LEGS: wire compression',
    re: /compression must be enabled/,
    note: 'gated on COMPRESSOR; the replica_set legs set COMPRESSOR (zstd on node 24, snappy on node 16, as upstream Evergreen test-*-compression tasks do) and run these there'
  },
  {
    name: 'MUTUALLY EXCLUSIVE BRANCH: optional dependency installed',
    re: /gcp-metadata to be installed|optional sdk installed|moduleExistsSync\(moduleName\)/,
    note: 'these are the "module NOT installed" branches; the optional modules (gcp-metadata, @aws-sdk/credential-providers, ...) ARE installed here, so the sibling "is installed" tests ran and passed'
  },
  {
    name: 'TOPOLOGY GATE',
    re: /topology|Topology|load-balanced|sharded|replicaset|'single'/,
    note: 'test targets another deployment topology; this workflow runs server, replica_set and sharded_cluster legs (load-balanced/serverless have no fork equivalent)'
  },
  {
    name: 'SERVER VERSION GATE',
    re: /mongodb version|MongoDBVersionFilter|mongodb: '|by the server/,
    note: 'test targets a MongoDB server version other than the 8.0 this leg runs'
  },
  {
    name: 'AUTH GATE',
    re: /no auth but auth is enabled|AuthFilter|AUTH === 'auth'/,
    note: 'test needs auth disabled; these legs run with auth enabled, as upstream Evergreen default tasks do'
  },
  {
    name: 'UPSTREAM-DISABLED / NOT APPLICABLE TO THE NODE DRIVER',
    re: /TODO|todo\(|SERVER-\d|DRIVERS-\d|NODE-\d|does not support|not applicable|not have a|does not implement|Test not applicable|only running this on windows|supposed to run in the environment|queryObjects|servers have not implemented|NodeJS does not have|skipTests\.includes|upstream source|Skipping until|only worked because of timing|require specific environment setups/,
    note: 'skipped in the upstream test source itself (ticketed TODO, spec skip-list, or feature the Node driver does not implement)'
  }
];

function categorize(reason) {
  for (const c of CATEGORIES) if (c.re.test(reason)) return c;
  return null;
}

function patch(Runner) {
  const origRun = Runner.prototype.run;
  Runner.prototype.run = function (fn, opts) {
    const stats = { passed: 0, failed: [], pending: new Map() };
    this.on('pass', () => stats.passed++);
    this.on('fail', t => stats.failed.push(clip(t.fullTitle ? t.fullTitle() : t.title, 200)));
    this.on('pending', t => {
      const reason = reasonOf(t);
      const file = t.file ? path.relative(process.cwd(), t.file) : '?';
      if (!stats.pending.has(reason)) stats.pending.set(reason, []);
      stats.pending.get(reason).push({ title: clip(t.title, 90), file });
    });
    this.once('end', () => report(stats));
    return origRun.call(this, fn, opts);
  };
}

function report(stats) {
  const out = [];
  let pendingTotal = 0;
  for (const v of stats.pending.values()) pendingTotal += v.length;
  out.push('');
  out.push('==================== SEAL SKIPPED-TEST REPORT ====================');
  if (process.env.SEAL_LEG) out.push(`leg: ${process.env.SEAL_LEG}`);
  out.push(`${pendingTotal} skipped tests in ${stats.pending.size} distinct skip reasons, grouped by category:`);
  const cats = new Map();
  const other = [];
  for (const [reason, tests] of stats.pending) {
    const c = categorize(reason);
    if (!c) {
      other.push([reason, tests]);
      continue;
    }
    if (!cats.has(c)) cats.set(c, []);
    cats.get(c).push([reason, tests]);
  }
  for (const c of CATEGORIES) {
    const groups = cats.get(c);
    if (!groups) continue;
    groups.sort((a, b) => b[1].length - a[1].length);
    const n = groups.reduce((a, g) => a + g[1].length, 0);
    const files = new Map();
    for (const [, tests] of groups) for (const t of tests) files.set(t.file, (files.get(t.file) || 0) + 1);
    out.push(`SKIP-CATEGORY [${n}] ${c.name} -- ${c.note}`);
    out.push(
      '    reasons: ' + clip(groups.map(([r, t]) => `${clip(r, 110)} (${t.length})`).join('; '), 1400)
    );
    out.push('    files: ' + clip([...files].map(([f, k]) => `${f.replace(/^test\//, '')}(${k})`).join(', '), 900));
  }
  other.sort((a, b) => b[1].length - a[1].length);
  for (const [reason, tests] of other) {
    const files = [...new Set(tests.map(t => t.file.replace(/^test\//, '')))].join(', ');
    out.push(
      clip(`SKIP [${tests.length}] ${reason} :: files: ${files} :: tests: ${tests.map(t => t.title).join(' | ')}`, 600)
    );
  }
  if (stats.failed.length) {
    out.push(`FAILED (${stats.failed.length}): ${stats.failed.slice(0, 50).join(' | ')}`);
  }
  out.push(
    `SEAL TEST SUMMARY: passed=${stats.passed} failed=${stats.failed.length} skipped=${pendingTotal}`
  );
  out.push('==================================================================');
  process.stdout.write(out.join('\n') + '\n');
}
