import { expect } from 'chai';

import {
  type CollectionOptions,
  type CommandStartedEvent,
  type DbOptions,
  type MongoClient,
  type MongoClientOptions
} from '../../mongodb';
import { filterForCommands } from '../shared';

// NODE-7958: timeoutMS has no effect
describe('timeoutMS is a no-op', function () {
  let client: MongoClient;
  const commands: CommandStartedEvent[] = [];

  afterEach(async function () {
    commands.length = 0;
    await client?.close();
  });

  context('when timeoutMS is set on the client', function () {
    beforeEach(async function () {
      client = this.configuration.newClient({}, { timeoutMS: 1, monitorCommands: true });
      client.on('commandStarted', filterForCommands('insert', commands));
    });

    it('does not time out operations and does not send maxTimeMS', async function () {
      const result = await client.db('timeout_ms_noop').collection('test').insertOne({ a: 1 });

      expect(result).to.have.property('acknowledged', true);
      expect(commands).to.have.lengthOf(1);
      expect(commands[0].command).to.not.have.property('maxTimeMS');
    });

    it('is not set on the client options', function () {
      expect(client.options).to.not.have.property('timeoutMS');
    });
  });

  context('when timeoutMS is set on an operation', function () {
    beforeEach(async function () {
      client = this.configuration.newClient({}, { monitorCommands: true });
      client.on('commandStarted', filterForCommands('find', commands));
    });

    it('does not time out the operation and does not send maxTimeMS', async function () {
      const docs = await client
        .db('timeout_ms_noop')
        .collection('test')
        .find({}, { timeoutMS: 1 })
        .toArray();

      expect(docs).to.be.an('array');
      expect(commands).to.have.lengthOf(1);
      expect(commands[0].command).to.not.have.property('maxTimeMS');
    });

    it('does not throw when timeoutMode is also set', async function () {
      const docs = await client
        .db('timeout_ms_noop')
        .collection('test')
        .find({}, { timeoutMode: 'iteration' })
        .toArray();

      expect(docs).to.be.an('array');
    });
  });

  // CVE-2026-119179 (GHSA-77w5-j825-v4qm): an operation that outlived timeoutMS threw a
  // MongoOperationTimeoutError after its command was sent, and the connection went back to the pool
  // with the server's reply unread, so the next operation on it could read another operation's reply.
  context(
    'when an operation outlives timeoutMS on a single pooled connection',
    { requires: { mongodb: '>=4.4', topology: ['single', 'replicaset'] } },
    function () {
      const appName = 'timeoutMSNoopPoolReuse';
      const dbName = 'timeout_ms_noop';
      const collectionName = 'pool_reuse';
      let configClient: MongoClient;

      const vectors: {
        where: string;
        uriOptions?: Record<string, unknown>;
        clientOptions?: MongoClientOptions;
        dbOptions?: DbOptions;
        collectionOptions?: CollectionOptions;
        operationOptions?: { timeoutMS?: number };
      }[] = [
        { where: 'the client options', clientOptions: { timeoutMS: 50 } },
        { where: 'the connection string', uriOptions: { timeoutMS: 50 } },
        { where: 'the Db', dbOptions: { timeoutMS: 50 } },
        { where: 'the Collection', collectionOptions: { timeoutMS: 50 } },
        { where: 'the operation', operationOptions: { timeoutMS: 50 } }
      ];

      beforeEach(async function () {
        configClient = this.configuration.newClient();
        await configClient.db(dbName).collection(collectionName).deleteMany({});
        // Hold the next insert from the test client for much longer than its timeoutMS
        await configClient.db('admin').command({
          configureFailPoint: 'failCommand',
          mode: { times: 1 },
          data: { failCommands: ['insert'], blockConnection: true, blockTimeMS: 500, appName }
        });
      });

      afterEach(async function () {
        await configClient.db('admin').command({ configureFailPoint: 'failCommand', mode: 'off' });
        await configClient.close();
      });

      for (const vector of vectors) {
        context(`when timeoutMS is set on ${vector.where}`, function () {
          beforeEach(function () {
            client = this.configuration.newClient(
              { ...vector.uriOptions },
              { ...vector.clientOptions, appName, maxPoolSize: 1 }
            );
          });

          it('does not time out, and the next operation reads its own reply', async function () {
            const collection = client
              .db(dbName, { ...vector.dbOptions })
              .collection(collectionName, { ...vector.collectionOptions });

            const insertResult = await collection.insertOne(
              { _id: 'first', secret: 'first-reply' },
              { ...vector.operationOptions }
            );
            expect(insertResult).to.have.property('insertedId', 'first');

            const found = await collection.findOne({ _id: 'first' }, { ...vector.operationOptions });
            expect(found).to.deep.equal({ _id: 'first', secret: 'first-reply' });

            const count = await collection.countDocuments({}, { ...vector.operationOptions });
            expect(count).to.equal(1);
          });
        });
      }
    }
  );
});
