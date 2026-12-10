import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTabStore } from '../extension/sw/tab-store.js';

function fakeArea() {
  const data = {};
  return {
    data,
    async get(key) {
      await Promise.resolve();
      if (key === null) return structuredClone(data);
      return key in data ? { [key]: structuredClone(data[key]) } : {};
    },
    async set(obj) {
      await Promise.resolve();
      Object.assign(data, structuredClone(obj));
    },
    async remove(keys) {
      for (const k of keys) delete data[k];
    },
  };
}

test('a remembered tab is claimed exactly once even under concurrent completes', async () => {
  const store = createTabStore(fakeArea());
  await store.remember(5, 'https://www.reddit.com/r/a/comments/x1/t/');
  const claims = await Promise.all([store.claimQueued(5), store.claimQueued(5), store.claimQueued(5)]);
  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal(claims.find(Boolean).queuedUrl, 'https://www.reddit.com/r/a/comments/x1/t/');
});

test('saved tabs stay claimed; failed tabs can be retried on the next load', async () => {
  const store = createTabStore(fakeArea());
  await store.remember(1, 'u1');
  await store.claimQueued(1);
  await store.setState(1, 'saved');
  assert.equal(await store.claimQueued(1), null);

  await store.remember(2, 'u2');
  await store.claimQueued(2);
  await store.setState(2, 'failed');
  assert.equal((await store.claimQueued(2)).queuedUrl, 'u2');
});

test('unknown tabs are never claimed and forget clears records', async () => {
  const area = fakeArea();
  const store = createTabStore(area);
  assert.equal(await store.claimQueued(9), null);
  await store.remember(3, 'u3');
  await store.claimBrowse(3, 'b');
  await store.forget(3);
  assert.deepEqual(area.data, {});
});

test('browse claims dedupe per tab and url, and can be released', async () => {
  const store = createTabStore(fakeArea());
  assert.equal(await store.claimBrowse(1, 'a'), true);
  assert.equal(await store.claimBrowse(1, 'a'), false);
  assert.equal(await store.claimBrowse(2, 'a'), true);
  assert.equal(await store.claimBrowse(1, 'b'), true);
  await store.releaseBrowse(1, 'b');
  assert.equal(await store.claimBrowse(1, 'b'), true);
});

test('job completion notifies once per (job, total)', async () => {
  const store = createTabStore(fakeArea());
  assert.equal(await store.claimNotify('j1', 3), true);
  assert.equal(await store.claimNotify('j1', 3), false);
  assert.equal(await store.claimNotify('j1', 4), true);
});

test('remember keeps hub, auto and opened; list returns remembered tabs only', async () => {
  const store = createTabStore(fakeArea());
  await store.remember(7, 'u7', { hub: 'Pi', auto: true, opened: 5 });
  await store.claimBrowse(8, 'b');
  await store.claimNotify('Pi:j', 1);
  assert.deepEqual(await store.list(), [{ tabId: 7, queuedUrl: 'u7', hub: 'Pi', auto: true, opened: 5, state: 'pending' }]);
});
