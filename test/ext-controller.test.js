import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createController } from '../extension/sw/controller.js';
import { createTabStore } from '../extension/sw/tab-store.js';

const THREAD = 'https://www.reddit.com/r/LocalLLaMA/comments/abc123/t/';
const LISTING = 'https://www.reddit.com/r/LocalLLaMA/top/?t=day';

function fakeArea() {
  const data = {};
  return {
    async get(key) { return key in data ? { [key]: structuredClone(data[key]) } : {}; },
    async set(obj) { Object.assign(data, structuredClone(obj)); },
    async remove(keys) { for (const k of keys) delete data[k]; },
  };
}

function setup({ queue = [], saveReply, extract, autoSave = false, tabStatus = 'loading' } = {}) {
  const log = { created: [], grouped: [], removed: [], saves: [], notes: [], badges: [], messages: [], nextCalls: 0 };
  let nextTabId = 100;
  const hub = {
    async next(max) {
      log.nextCalls++;
      const urls = queue.splice(0, max);
      return { urls, remaining: queue.length };
    },
    async status() { return { queued: queue.length, jobs: [] }; },
    async save(body) {
      log.saves.push(body);
      if (saveReply instanceof Error) throw saveReply;
      return saveReply ?? { file: 'f.md' };
    },
  };
  const browser = {
    async createTab(url, windowId) {
      const tab = { id: nextTabId++, url, windowId };
      log.created.push(tab);
      return tab;
    },
    async getTab(id) { return { ...log.created.find((t) => t.id === id), status: tabStatus }; },
    async groupTabs(ids, windowId) { log.grouped.push({ ids, windowId }); return 1; },
    async groupTabIds() { return log.created.map((t) => t.id); },
    async removeTabs(ids) { log.removed.push(...ids); },
    async sendMessage(tabId, msg) {
      log.messages.push({ tabId, msg });
      if (msg.type === 'reddit-bridge/toast') return { ok: true };
      return extract ? extract(tabId, msg) : { ok: true, payload: { kind: 'thread', url: THREAD } };
    },
  };
  const controller = createController({
    hub, browser,
    store: createTabStore(fakeArea()),
    notify: (m) => log.notes.push(m),
    setBadge: (b) => log.badges.push(b),
    autoSaveBrowse: async () => autoSave,
    sleep: async () => {},
  });
  return { controller, log, hub, browser };
}

test('openNextBatch opens background tabs for at most 10 queued reddit URLs and groups them', async () => {
  const queue = Array.from({ length: 12 }, (_, i) => `https://www.reddit.com/r/a/comments/p${i}/t/`);
  queue.splice(3, 0, 'https://evil.example/x');
  const { controller, log } = setup({ queue });
  await controller.openNextBatch(7);
  assert.equal(log.nextCalls, 1);
  assert.equal(log.created.length, 9);
  assert.ok(log.created.every((t) => t.url.startsWith('https://www.reddit.com/') && t.windowId === 7));
  assert.deepEqual(log.grouped, [{ ids: log.created.map((t) => t.id), windowId: 7 }]);
  assert.deepEqual(log.badges.at(-1), { text: '3', title: '佇列還有 3 頁' });
});

test('openNextBatch on an empty queue notifies and opens nothing', async () => {
  const { controller, log } = setup();
  await controller.openNextBatch(1);
  assert.equal(log.created.length, 0);
  assert.match(log.notes[0], /佇列是空的/);
});

test('a batch tab auto-saves once with its queuedUrl', async () => {
  const { controller, log } = setup({ queue: [THREAD] });
  await controller.openNextBatch(1);
  const tab = { ...log.created[0], url: 'https://www.reddit.com/r/LocalLLaMA/comments/abc123/redirected/' };
  await Promise.all([controller.onTabComplete(tab), controller.onTabComplete(tab)]);
  await controller.onTabComplete(tab);
  assert.equal(log.saves.length, 1);
  assert.equal(log.saves[0].queuedUrl, THREAD);
});

test('a tab already complete when registered is saved without waiting for an event', async () => {
  const { controller, log } = setup({ queue: [THREAD], tabStatus: 'complete' });
  await controller.openNextBatch(1);
  assert.equal(log.saves.length, 1);
});

test('auto-save retries until the content script answers', async () => {
  let calls = 0;
  const extract = async () => {
    calls++;
    if (calls === 1) throw new Error('Could not establish connection. Receiving end does not exist.');
    if (calls === 2) return { ok: false, error: '找不到貼文元素' };
    return { ok: true, payload: { kind: 'thread' } };
  };
  const { controller, log } = setup({ queue: [THREAD], extract });
  await controller.openNextBatch(1);
  await controller.onTabComplete(log.created[0]);
  assert.equal(calls, 3);
  assert.equal(log.saves.length, 1);
});

test('auto-save gives up after the retry budget and notifies with the URL', async () => {
  const extract = async () => ({ ok: false, error: '這頁沒有找到任何貼文' });
  const { controller, log } = setup({ queue: [THREAD], extract });
  await controller.openNextBatch(1);
  await controller.onTabComplete(log.created[0]);
  assert.equal(log.saves.length, 0);
  assert.equal(log.messages.length, 6);
  assert.ok(log.notes.some((n) => n.includes(THREAD) && n.includes('這頁沒有找到任何貼文')));
});

test('saving never opens pages or pops the queue', async () => {
  const { controller, log, hub, browser } = setup({ autoSave: true, saveReply: { file: 'f.md', job: { id: 'j', saved: 1, total: 1 } } });
  hub.next = async () => { throw new Error('must not pop the queue while saving'); };
  browser.createTab = async () => { throw new Error('must not open tabs while saving'); };
  await controller.onTabComplete({ id: 1, url: THREAD });
  await controller.manualSave({ id: 2, url: LISTING }, false);
  await controller.manualSave({ id: 3, url: THREAD }, true);
  assert.equal(log.saves.length, 3);
  assert.equal(log.created.length, 0);
});

test('completion notification fires once per job total', async () => {
  const { controller, log } = setup({ saveReply: { file: 'f.md', job: { id: 'j1', saved: 2, total: 2 } } });
  await controller.manualSave({ id: 1, url: THREAD }, false);
  await controller.manualSave({ id: 1, url: THREAD }, false);
  assert.deepEqual(log.notes.filter((n) => n.startsWith('批次完成')), ['批次完成 2/2（j1）']);
});

test('browsing auto-save is off by default and only covers threads and listings once per url', async () => {
  const off = setup();
  await off.controller.onTabComplete({ id: 1, url: THREAD });
  assert.equal(off.log.saves.length, 0);

  const on = setup({ autoSave: true });
  await on.controller.onTabComplete({ id: 1, url: THREAD });
  await on.controller.onTabComplete({ id: 1, url: THREAD });
  await on.controller.onTabComplete({ id: 1, url: 'https://www.reddit.com/user/x/' });
  await on.controller.onTabComplete({ id: 1, url: LISTING });
  await on.controller.onTabComplete({ id: 2, url: 'https://example.com/' });
  assert.equal(on.log.saves.length, 2);
  assert.ok(on.log.saves.every((s) => !('queuedUrl' in s)));
});

test('manual save toasts in the page and passes queuedUrl for batch tabs', async () => {
  const { controller, log } = setup({ queue: [THREAD], saveReply: { file: 'x.md', job: { id: 'j', saved: 1, total: 3 } } });
  await controller.openNextBatch(1);
  const tab = log.created[0];
  await controller.manualSave(tab, false);
  assert.equal(log.saves[0].queuedUrl, THREAD);
  const toast = log.messages.find((m) => m.msg.type === 'reddit-bridge/toast');
  assert.deepEqual(toast.msg, { type: 'reddit-bridge/toast', text: '已存到 inbox：x.md（j 1/3）', ok: true });
  await controller.onTabComplete(tab);
  assert.equal(log.saves.length, 1);
});

test('manual save errors toast red; raw saves omit queuedUrl; non-reddit tabs notify', async () => {
  const err = Object.assign(new Error('x'), { userMessage: '認證失敗，請檢查 extension/secret.js' });
  const { controller, log } = setup({ queue: [THREAD], saveReply: err });
  await controller.openNextBatch(1);
  await controller.manualSave(log.created[0], true);
  assert.equal(log.saves[0].queuedUrl, undefined);
  assert.equal(log.messages.find((m) => m.msg.type === 'reddit-bridge/extract').msg.raw, true);
  const toast = log.messages.at(-1).msg;
  assert.equal(toast.ok, false);
  assert.match(toast.text, /認證失敗/);

  await controller.manualSave({ id: 9, url: 'https://example.com/' }, false);
  assert.match(log.notes.at(-1), /不是 www\.reddit\.com/);
});

test('closeGroup removes the group tabs and the badge shows ! when the daemon is down', async () => {
  const { controller, log, hub } = setup({ queue: [THREAD, LISTING] });
  await controller.openNextBatch(1);
  await controller.closeGroup();
  assert.deepEqual(log.removed, log.created.map((t) => t.id));

  hub.status = async () => { throw Object.assign(new Error('down'), { userMessage: '連不到' }); };
  await controller.refreshBadge();
  assert.deepEqual(log.badges.at(-1), { text: '!', title: '連不到', error: true });
});
