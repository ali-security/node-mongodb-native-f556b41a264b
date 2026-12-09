import { expect } from 'chai';

import { Db, type DbOptions, MongoClient, ReadPreference } from '../mongodb';

describe('class Db', function () {
  describe('runCursorCommand()', function () {
    it('does not throw when given frozen options', function () {
      const client = new MongoClient('mongodb://localhost:27017');
      const options = Object.freeze({ timeoutMS: 100 });

      expect(() => client.db().runCursorCommand({ a: 1 }, options)).to.not.throw();
    });
  });

  // CVE-2026-119179: timeoutMS is a no-op, so a Db never carries one to its operations
  describe('timeoutMS', function () {
    it('is not inherited from the client or kept from the Db options', function () {
      const client = new MongoClient('mongodb://localhost:27017/?timeoutMS=100', { timeoutMS: 100 });
      const db = client.db('test', { timeoutMS: 100 });

      expect(db.timeoutMS).to.be.undefined;
      expect(db.s.options).to.not.have.property('timeoutMS');
      expect(db.collection('test').timeoutMS).to.be.undefined;
    });
  });

  describe('secondaryOk', function () {
    const client = new MongoClient('mongodb://localhost:27017');
    const secondary_ok = 'secondaryOk';

    it('should be false when readPreference is Primary', function () {
      const options: DbOptions = { readPreference: ReadPreference.PRIMARY };
      const mydb = new Db(client, 'mydb', options);

      expect(mydb).property(secondary_ok).to.be.false;
    });

    it('should be true when readPreference is Primary Preferred', function () {
      const options: DbOptions = { readPreference: ReadPreference.PRIMARY_PREFERRED };
      const mydb = new Db(client, 'mydb', options);

      expect(mydb).property(secondary_ok).to.be.true;
    });

    it('should be true when readPreference is Secondary', function () {
      const options: DbOptions = { readPreference: ReadPreference.SECONDARY };
      const mydb = new Db(client, 'mydb', options);

      expect(mydb).property(secondary_ok).to.be.true;
    });

    it('should be true when readPreference is Secondary Preferred', function () {
      const options: DbOptions = { readPreference: ReadPreference.SECONDARY_PREFERRED };
      const mydb = new Db(client, 'mydb', options);

      expect(mydb).property(secondary_ok).to.be.true;
    });

    it('should be true when readPreference is Nearest', function () {
      const options: DbOptions = { readPreference: ReadPreference.NEAREST };
      const mydb = new Db(client, 'mydb', options);

      expect(mydb).property(secondary_ok).to.be.true;
    });
  });
});
