import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHubClient } from '../extension/sw/hub-client.js';

function fakeFetch(reply) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    if (reply instanceof Error) throw reply;
    return { ok: reply.status < 400, status: reply.status, json: async () => reply.json };
  };
  return { impl, calls };
}

test('posts JSON with X-Auth to the /ext endpoints', async () => {
  const f = fakeFetch({ status: 200, json: { urls: ['https://www.reddit.com/r/a/'], remaining: 0 } });
  const hub = createHubClient({ base: 'http://127.0.0.1:51738', secret: 's3', fetchImpl: f.impl });
  const res = await hub.next();
  assert.deepEqual(res, { urls: ['https://www.reddit.com/r/a/'], remaining: 0 });
  assert.equal(f.calls[0].url, 'http://127.0.0.1:51738/ext/next');
  assert.equal(f.calls[0].init.method, 'POST');
  assert.equal(f.calls[0].init.headers['X-Auth'], 's3');
  assert.equal(f.calls[0].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(f.calls[0].body, { max: 10 });

  await hub.status();
  assert.equal(f.calls[1].url, 'http://127.0.0.1:51738/ext/status');
  assert.deepEqual(f.calls[1].body, {});

  await hub.save({ kind: 'thread', queuedUrl: 'q' });
  assert.equal(f.calls[2].url, 'http://127.0.0.1:51738/ext/save');
  assert.deepEqual(f.calls[2].body, { kind: 'thread', queuedUrl: 'q' });
});

test('maps failures to Traditional Chinese user messages', async () => {
  const cases = [
    [new TypeError('Failed to fetch'), /連不到 reddit-bridge daemon/],
    [{ status: 403 }, /認證失敗/],
    [{ status: 413 }, /16MB/],
    [{ status: 500 }, /daemon 回應錯誤 500/],
  ];
  for (const [reply, pattern] of cases) {
    const hub = createHubClient({ base: 'http://h', secret: 's', fetchImpl: fakeFetch(reply).impl });
    await assert.rejects(hub.status(), (e) => pattern.test(e.userMessage));
  }
});
