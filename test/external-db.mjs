// CI fixtures only. No production credentials or business tables.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { createConnection } from 'mysql2/promise';
import { dbStep, mysqlIdentity } from '../lib/database.mjs';

for (const driver of ['postgres', 'mysql']) {
  const urlEnv = 'FLOWCHECK_' + driver.toUpperCase(),
    socketEnv = urlEnv + '_SOCKET';
  const env = process.env,
    pg = driver === 'postgres';
  test(
    driver + ' real SQL • read, count, mismatched amount and safe bindings',
    { timeout: 25000 },
    async () => {
      assert.equal(env.FLOWCHECK_DB_FIXTURES, '1', 'Only run this test on disposable local fixtures');
      assert(env[urlEnv], urlEnv + ' is required');
      const url = new URL(env[urlEnv]);
      assert(['127.0.0.1', 'localhost'].includes(url.hostname));
      assert.equal(url.pathname, '/flowcheck_test');
      const settings = {
        ...(pg ? {} : mysqlIdentity(env, urlEnv)),
        user: url.username,
        password: decodeURIComponent(url.password),
        host: url.hostname,
        port: Number(url.port) || (pg ? 5432 : 3306),
        database: 'flowcheck_test',
      };
      if (env[socketEnv]) settings[pg ? 'host' : 'socketPath'] = env[socketEnv];
      const admin = pg ? new Client(settings) : await createConnection(settings);
      if (pg) await admin.connect();
      const table = 'fc_' + randomBytes(6).toString('hex');
      try {
        await admin.query('CREATE TABLE ' + table + ' (id INT PRIMARY KEY, amount INT, tag VARCHAR(20))');
        await admin.query('INSERT INTO ' + table + " VALUES (7,80,'case1'),(8,50,NULL)");
        const context = {
          root: '.',
          env,
          options: {},
          config: { databases: { shop: { driver, urlEnv, ...(env[socketEnv] ? { socketEnv } : {}) } } },
          vars: { order: 7 },
        };
        const s = {
          type: 'db',
          database: 'shop',
          table,
          where: { id: '{{order}}' },
          expect: { count: 1, row: { amount: 80 } },
          save: { saved: 'amount' },
        };
        const ok = await dbStep(s, context);
        assert.ok(ok.checks.every((c) => c.ok));
        assert.equal(context.vars.saved, 80);
        const mismatch = await dbStep({ ...s, expect: { count: 1, row: { amount: 99 } } }, context);
        assert.equal(mismatch.checks[1].ok, false);
        for (const [where, count] of [
          [{ tag: null }, 1],
          [{ tag: "O'Reilly" }, 0],
          [{}, 2],
        ]) {
          const result = await dbStep(
            { type: 'db', database: 'shop', table, where, expect: { count } },
            context,
          );
          assert(result.checks.every((c) => c.ok));
        }
      } finally {
        await admin.query('DROP TABLE IF EXISTS ' + table);
        await admin.end();
      }
    },
  );
}
