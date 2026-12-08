import { test } from 'node:test';
import assert from 'node:assert/strict';
import { topStatements } from '../src/probes.mjs';

// A client that answers the ranking query (no texts) and the text query, and records what it was sent.
function fakeClient(ranked, texts) {
  const sent = [];
  return {
    sent,
    async query(sql, params) {
      sent.push({ sql: sql.trim(), params });
      if (/pg_stat_statements\(false\)/.test(sql)) return { rows: ranked() };
      if (/pg_stat_statements\(true\)/.test(sql)) return { rows: texts.filter((t) => params[0].includes(t.queryid)) };
      return { rows: [] }; // BEGIN, SET LOCAL, COMMIT
    },
  };
}

const row = (queryid, total) => ({ datname: 'app', rolname: 'app', dbid: '5', userid: '10', queryid, calls: '1', total_exec_time: total });
const text = (queryid, query) => ({ dbid: '5', userid: '10', queryid, query });

test('ranks without texts and fetches texts only for statements not cached', async () => {
  let ranked = [row('1', 9), row('2', 8)];
  const client = fakeClient(() => ranked, [text('1', 'SELECT 1'), text('2', 'SELECT 2'), text('3', 'SELECT 3')]);

  const first = await topStatements(client, 'public');
  assert.deepEqual(first.map((r) => [r.queryid, r.query]), [['1', 'SELECT 1'], ['2', 'SELECT 2']]);
  assert.ok(!('dbid' in first[0]) && !('userid' in first[0]), 'internal keys stay out of the report');
  assert.ok(client.sent.some((q) => q.sql === "SET LOCAL work_mem = '64MB'"), 'texts are read with work_mem raised for that transaction');
  assert.ok(!client.sent.some((q) => /^SELECT[\s\S]*FROM "public"\.pg_stat_statements s/.test(q.sql)), 'the view with every text is never read');

  client.sent.length = 0;
  await topStatements(client, 'public');
  assert.equal(client.sent.length, 1, 'nothing new in the top 15: one query, no text read');

  client.sent.length = 0;
  ranked = [row('3', 10), row('1', 9)];
  const third = await topStatements(client, 'public');
  assert.deepEqual(third.map((r) => r.query), ['SELECT 3', 'SELECT 1']);
  assert.deepEqual(client.sent.find((q) => q.params)?.params, [['3']], 'only the newcomer is fetched');
});

test('a statement PostgreSQL has no text for is not fetched again', async () => {
  const client = fakeClient(() => [row('77', 5)], []);
  assert.equal((await topStatements(client, 'public'))[0].query, null);
  client.sent.length = 0;
  await topStatements(client, 'public');
  assert.equal(client.sent.length, 1);
});
