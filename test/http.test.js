import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createDaemon } from '../daemon/index.js';

const SECRET = 'test-secret-123';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reddit-bridge-http-'));
let server;
let base;

before(async () => {
  server = createDaemon({ dir, secret: Buffer.from(SECRET) });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const post = (p, body, headers = {}) =>
  fetch(base + p, {
    method: 'POST',
    headers: { 'X-Auth': SECRET, 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

test('OPTIONS is 204 without auth', async () => {
  const r = await fetch(`${base}/ext/save`, { method: 'OPTIONS' });
  assert.equal(r.status, 204);
});

test('missing or wrong X-Auth is 403 on every route', async () => {
  for (const p of ['/ext/save', '/ext/next', '/ext/status', '/ext/fail', '/ext/hello', '/mcp', '/nope']) {
    assert.equal((await post(p, {}, { 'X-Auth': 'wrong' })).status, 403, p);
    assert.equal((await fetch(base + p, { method: 'POST', body: '{}' })).status, 403, p);
  }
});

test('unknown path is 404, GET on ext is 405', async () => {
  assert.equal((await post('/nope', {})).status, 404);
  assert.equal((await fetch(`${base}/ext/status`, { headers: { 'X-Auth': SECRET } })).status, 405);
});

test('/ext/save validates body', async () => {
  assert.equal((await post('/ext/save', '{bad')).status, 400);
  assert.equal((await post('/ext/save', '[]')).status, 400);
  assert.equal((await post('/ext/save', { kind: 'video', markdown: 'x' })).status, 400);
  assert.equal((await post('/ext/save', { kind: 'thread', markdown: '' })).status, 400);
});

test('/ext/save over 16MB is 413', async () => {
  const big = JSON.stringify({ kind: 'thread', markdown: 'x'.repeat(16 * 1024 * 1024) });
  const r = await post('/ext/save', big);
  assert.equal(r.status, 413);
});

test('/ext/save writes export and reports job progress; /ext/status and /ext/next follow', async () => {
  const jobId = '20261123-1305-ab12';
  const url = 'https://www.reddit.com/r/x/comments/abc123/t/';
  fs.mkdirSync(path.join(dir, 'jobs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'jobs', `${jobId}.json`), JSON.stringify({ id: jobId, question: 'q', created: 'x', closed: false, pages: [{ url, queued: 'x' }] }));
  fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify([{ url, added: 'x', job: jobId }, { url: 'https://www.reddit.com/r/y/', added: 'x' }]));

  let r = await post('/ext/status', {});
  assert.deepEqual(await r.json(), { queued: 2, jobs: [{ id: jobId, question: 'q', saved: 0, total: 1 }] });

  r = await post('/ext/next', { max: 1 });
  assert.deepEqual(await r.json(), { urls: [url], remaining: 1 });

  r = await post('/ext/save', { kind: 'thread', sub: 'x', id: 'abc123', url, title: 't', markdown: '# t', queuedUrl: url });
  assert.equal(r.status, 200);
  const saved = await r.json();
  assert.match(saved.file, /^\d{8}-\d{6}-thread-x-abc123\.md$/);
  assert.deepEqual(saved.job, { id: jobId, saved: 1, total: 1 });
  assert.equal(fs.readFileSync(path.join(dir, saved.file), 'utf8'), '# t');

  r = await post('/ext/next', { max: 'lots' });
  assert.deepEqual(await r.json(), { urls: ['https://www.reddit.com/r/y/'], remaining: 0 });
});

test('/mcp works with the SDK streamable HTTP client and X-Auth header', async () => {
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { 'X-Auth': SECRET } } });
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 8);
  const r = await client.callTool({ name: 'list_jobs', arguments: {} });
  assert.equal(r.isError, undefined);
  await client.close();
});

test('/mcp rejects the SDK client without X-Auth', async () => {
  const client = new Client({ name: 'test', version: '0' });
  await assert.rejects(client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`))));
});

test('/ext/fail marks the queued page failed; bad body is 400', async () => {
  const jobId = '20261124-0900-cd34';
  const url = 'https://www.reddit.com/r/z/comments/fff111/t/';
  fs.writeFileSync(path.join(dir, 'jobs', `${jobId}.json`), JSON.stringify({ id: jobId, question: 'q', created: 'x', closed: false, pages: [{ url, queued: 'x' }] }));
  assert.equal((await post('/ext/fail', {})).status, 400);
  const r = await post('/ext/fail', { queuedUrl: url, error: 'timeout' });
  assert.deepEqual(await r.json(), { job: jobId });
  const page = JSON.parse(fs.readFileSync(path.join(dir, 'jobs', `${jobId}.json`), 'utf8')).pages[0];
  assert.equal(page.error, 'timeout');
  assert.ok(page.failedAt);
  assert.deepEqual(await (await post('/ext/fail', { queuedUrl: 'https://www.reddit.com/r/none/' })).json(), { job: null });
});

test('/ext/hello registers the client and writes clients.json', async () => {
  const r = await post('/ext/hello', { client: 'surface', version: '0.2.0', auto: true });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.client, 'surface');
  assert.equal(typeof body.queued, 'number');
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'clients.json'), 'utf8'));
  const surface = saved.find((c) => c.name === 'surface');
  assert.deepEqual([surface.version, surface.auto], ['0.2.0', true]);
});
