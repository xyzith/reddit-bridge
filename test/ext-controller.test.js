import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AUTO_MAX_OPEN, NO_HUBS, STALE_MS, createController } from '../extension/sw/controller.js';
import { createTabStore } from '../extension/sw/tab-store.js';

const THREAD = 'https://www.reddit.com/r/LocalLLaMA/comments/abc123/t/';
const LISTING = 'https://www.reddit.com/r/LocalLLaMA/top/?t=day';

function fakeArea() {
  const data = {};
  return {
    async get(key) {
      if (key === null) return structuredClone(data);
      return key in data ? { [key]: structuredClone(data[key]) } : {};
    },
    async set(obj) { Object.assign(data, structuredClone(obj)); },
    async remove(keys) { for (const k of keys) delete data[k]; },
  };
}

function fakeHub(name, queue, log, saveReply) {
  return {
    name,
    statusBodies: [],
    fails: [],
    async next(max) {
      log.nextCalls++;
      const urls = queue.splice(0, max);
      return { urls, remaining: queue.length };
    },
    async status(body) { this.statusBodies.push(body); return { queued: queue.length, jobs: [] }; },
    async save(body) {
      log.saves.push({ hub: name, ...body });
      if (saveReply instanceof Error) throw saveReply;
      return saveReply ?? { file: 'f.md' };
    },
    async fail(queuedUrl, error) { this.fails.push({ queuedUrl, error }); return { job: null }; },
    hellos: [],
    async hello(body) { this.hellos.push(body); return { client: 'x', queued: queue.length }; },
  };
}

function setup({ queue = [], piQueue, saveReply, extract, autoSave = false, autoOpen = false, tabStatus = 'loading' } = {}) {
  const log = { created: [], grouped: [], removed: [], saves: [], notes: [], badges: [], messages: [], nextCalls: 0 };
  let nextTabId = 100;
  let clock = 1_000_000;
  const flags = { autoOpen };
  const hub = fakeHub('NAVI', queue, log, saveReply);
  const hubs = [hub];
  if (piQueue) hubs.push(fakeHub('Pi', piQueue, log, saveReply));
  const browser = {
    async createTab(url, windowId) {
      const tab = { id: nextTabId++, url, windowId };
      log.created.push(tab);
      return tab;
    },
    async getTab(id) { return { ...log.created.find((t) => t.id === id), status: tabStatus }; },
    async groupTabs(ids, windowId) { log.grouped.push({ ids, windowId }); return 1; },
    async groupTabIds() { return log.created.map((t) => t.id).filter((id) => !log.removed.includes(id)); },
    async removeTabs(ids) { log.removed.push(...ids); },
    async backgroundWindow() { return 42; },
    async sendMessage(tabId, msg) {
      log.messages.push({ tabId, msg });
      if (msg.type === 'reddit-bridge/toast') return { ok: true };
      return extract ? extract(tabId, msg) : { ok: true, payload: { kind: 'thread', url: THREAD } };
    },
  };
  const controller = createController({
    getHubs: async () => hubs, browser,
    store: createTabStore(fakeArea()),
    notify: (m) => log.notes.push(m),
    setBadge: (b) => log.badges.push(b),
    autoSaveBrowse: async () => autoSave,
    autoOpen: async () => flags.autoOpen,
    now: () => clock,
    sleep: async () => {},
  });
  return { controller, log, hub, hubs, browser, advance: (ms) => { clock += ms; }, setAuto: (v) => { flags.autoOpen = v; } };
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
  assert.equal(log.saves[0].hub, 'NAVI');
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

test('openNextBatch splits a batch between hubs and saves each page back to the hub that queued it', async () => {
  const navi = Array.from({ length: 8 }, (_, i) => `https://www.reddit.com/r/n/comments/n${i}/t/`);
  const pi = Array.from({ length: 8 }, (_, i) => `https://www.reddit.com/r/p/comments/p${i}/t/`);
  const { controller, log } = setup({ queue: navi, piQueue: pi });
  await controller.openNextBatch(1);
  assert.equal(log.created.filter((t) => t.url.includes('/r/n/')).length, 5);
  assert.equal(log.created.filter((t) => t.url.includes('/r/p/')).length, 5);
  const piTab = log.created.find((t) => t.url.includes('/r/p/'));
  await controller.onTabComplete(piTab);
  assert.deepEqual(log.saves.map((s) => [s.hub, s.queuedUrl]), [['Pi', piTab.url]]);
  assert.match(log.badges.at(-1).title, /NAVI 3、Pi 3/);
});

test('a hub with a short queue leaves its share to the others', async () => {
  const pi = Array.from({ length: 12 }, (_, i) => `https://www.reddit.com/r/p/comments/p${i}/t/`);
  const { controller, log } = setup({ queue: [THREAD], piQueue: pi });
  await controller.openNextBatch(1);
  assert.equal(log.created.length, 10);
  assert.equal(log.created.filter((t) => t.url.includes('/r/p/')).length, 9);
});

test('a popped URL whose tab cannot be created, or is closed before saving, is reported failed', async () => {
  const { controller, log, hub, browser } = setup({ queue: [THREAD, LISTING] });
  const createTab = browser.createTab;
  browser.createTab = async (url, w) => {
    if (url === LISTING) throw new Error('No window with id');
    return createTab(url, w);
  };
  await controller.openNextBatch(1);
  assert.deepEqual(hub.fails.map((f) => f.queuedUrl), [LISTING]);
  await controller.onTabRemoved(log.created[0].id);
  assert.deepEqual(hub.fails.map((f) => [f.queuedUrl, f.error]).at(-1), [THREAD, '分頁在存檔前被關掉']);
});

test('closing a tab after it saved reports nothing', async () => {
  const { controller, log, hub } = setup({ queue: [THREAD] });
  await controller.openNextBatch(1);
  await controller.onTabComplete(log.created[0]);
  await controller.onTabRemoved(log.created[0].id);
  assert.deepEqual(hub.fails, []);
});

test('an unreachable hub does not turn the badge red or block the others', async () => {
  const { controller, log, hubs } = setup({ queue: [THREAD], piQueue: [] });
  const down = Object.assign(new Error('down'), { userMessage: '連不到 Pi 的 reddit-bridge daemon' });
  hubs[1].status = async () => { throw down; };
  hubs[1].next = async () => { throw down; };
  await controller.openNextBatch(1);
  assert.equal(log.created.length, 1);
  const badge = log.badges.at(-1);
  assert.equal(badge.error, undefined);
  assert.match(badge.title, /連不到 Pi/);

  hubs[0].status = async () => { throw down; };
  await controller.refreshBadge();
  assert.equal(log.badges.at(-1).error, true);
});

test('failed auto-save reports to the hub', async () => {
  const extract = async () => ({ ok: false, error: '這頁沒有找到任何貼文' });
  const { controller, log, hub } = setup({ queue: [THREAD], extract });
  await controller.openNextBatch(1);
  await controller.onTabComplete(log.created[0]);
  assert.deepEqual(hub.fails, [{ queuedUrl: THREAD, error: '這頁沒有找到任何貼文' }]);
  assert.deepEqual(log.removed, [], 'manual batches keep their tabs');
});

test('autoTick does nothing while auto-open is off', async () => {
  const { controller, log } = setup({ queue: [THREAD] });
  await controller.autoTick();
  assert.equal(log.nextCalls, 0);
});

test('autoTick opens into the background window, tells hubs auto is on, and closes tabs once saved', async () => {
  const { controller, log, hub } = setup({ queue: [THREAD, LISTING], autoOpen: true });
  await controller.autoTick();
  assert.equal(log.created.length, 2);
  assert.ok(log.created.every((t) => t.windowId === 42));
  assert.equal(hub.statusBodies.at(-1).auto, true);
  assert.deepEqual(log.notes, []);
  await controller.onTabComplete(log.created[0]);
  assert.deepEqual(log.removed, [log.created[0].id]);
});

test('leftover manual tabs do not count against the auto limit', async () => {
  const queue = Array.from({ length: 12 }, (_, i) => `https://www.reddit.com/r/a/comments/m${i}/t/`);
  const { controller, log, setAuto } = setup({ queue });
  await controller.openNextBatch(1);
  assert.equal(log.created.length, 10);
  setAuto(true);
  await controller.autoTick();
  assert.equal(log.created.length, 12, 'auto mode still opens the rest');
});

test('autoTick keeps at most AUTO_MAX_OPEN research tabs open', async () => {
  const queue = Array.from({ length: 25 }, (_, i) => `https://www.reddit.com/r/a/comments/q${i}/t/`);
  const { controller, log } = setup({ queue, autoOpen: true });
  await controller.autoTick();
  await controller.autoTick();
  assert.equal(log.created.length, AUTO_MAX_OPEN);
  await controller.onTabComplete(log.created[0]);
  await controller.onTabComplete(log.created[1]);
  await controller.autoTick();
  assert.equal(log.created.length, AUTO_MAX_OPEN + 2);
});

test('autoTick gives up stale auto tabs: reports, closes, notifies', async () => {
  const { controller, log, hub, advance } = setup({ queue: [THREAD], autoOpen: true });
  await controller.autoTick();
  advance(STALE_MS);
  await controller.autoTick();
  assert.deepEqual(hub.fails, [{ queuedUrl: THREAD, error: '頁面載入或擷取逾時' }]);
  assert.deepEqual(log.removed, [log.created[0].id]);
  assert.ok(log.notes.some((n) => n.includes('逾時')));
});

test('handshake says hello to every hub even if one is down, then refreshes the badge', async () => {
  const { controller, log, hubs } = setup({ queue: [THREAD], piQueue: [], autoOpen: true });
  hubs[1].hello = async () => { throw new Error('down'); };
  await controller.handshake();
  assert.deepEqual(hubs[0].hellos, [{ auto: true }]);
  assert.match(log.badges.at(-1).title, /佇列還有 1 頁/);
});

test('with no hubs configured the badge points to the options page and nothing opens', async () => {
  const log = { notes: [], badges: [] };
  const controller = createController({
    getHubs: async () => [], browser: {}, store: createTabStore(fakeArea()),
    notify: (m) => log.notes.push(m), setBadge: (b) => log.badges.push(b),
  });
  await controller.refreshBadge();
  assert.deepEqual(log.badges.at(-1), { text: '!', title: NO_HUBS, error: true });
  await controller.openNextBatch(1);
  assert.deepEqual(log.notes, [NO_HUBS]);
});
