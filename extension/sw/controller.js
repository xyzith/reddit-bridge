import { NEXT_MAX } from './hub-client.js';
import { badgeText, isRedditUrl, jobCompleted, pageKind } from './pages.js';

export const RETRY_DELAYS_MS = [500, 1000, 2000, 3000, 5000];
// Unattended mode: at most this many research tabs open at once, and a tab that has not saved by STALE_MS is given up.
export const AUTO_MAX_OPEN = 10;
export const STALE_MS = 3 * 60 * 1000;
const NOT_READY = '分頁的擷取腳本還沒載入，請重新整理（F5）後再試';

export const NO_HUBS = '還沒設定 hub，請到 reddit-bridge 的選項頁新增';

// getHubs: async () => hub clients in order (read fresh each time: the options page can change them);
// the first is the default hub for Alt+R and browse auto-save.
export function createController({
  getHubs, browser, store, notify, setBadge,
  autoSaveBrowse = async () => false,
  autoOpen = async () => false,
  now = () => Date.now(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  retryDelays = RETRY_DELAYS_MS,
}) {
  async function hubFor(rec) {
    const hubs = await getHubs();
    const hub = hubs.find((h) => h.name === rec?.hub) ?? (rec?.hub ? null : hubs[0]);
    if (!hub) throw Object.assign(new Error('no hub'), { userMessage: rec?.hub ? `hub「${rec.hub}」已從設定移除` : NO_HUBS });
    return hub;
  }
  const label = async (hub) => ((await getHubs()).length > 1 ? `${hub.name} ` : '');
  const userMessage = (e) => e?.userMessage || e?.message || String(e);
  let ticking = false;
  const unfinished = (rec) => rec && rec.state !== 'saved' && rec.state !== 'failed';

  async function refreshBadge() {
    const hubs = await getHubs();
    if (!hubs.length) {
      await setBadge({ text: '!', title: NO_HUBS, error: true });
      return;
    }
    const auto = await autoOpen();
    const results = await Promise.allSettled(hubs.map((h) => h.status({ auto })));
    const down = [];
    const parts = [];
    let queued = 0;
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') {
        const n = Number(r.value?.queued) || 0;
        queued += n;
        if (hubs.length > 1) parts.push(`${hubs[i].name} ${n}`);
      } else {
        down.push(userMessage(r.reason));
      }
    });
    if (down.length === hubs.length) {
      await setBadge({ text: '!', title: down.join('；'), error: true });
      return;
    }
    let title = queued ? `佇列還有 ${queued} 頁` : '佇列是空的';
    if (parts.length) title += `（${parts.join('、')}）`;
    if (auto) title += '，自動開頁中';
    if (down.length) title += `；${down.join('；')}`;
    await setBadge({ text: badgeText(queued), title });
  }

  async function extract(tabId, raw, delays) {
    let lastError = NOT_READY;
    for (let attempt = 0; attempt <= delays.length; attempt++) {
      if (attempt > 0) await sleep(delays[attempt - 1]);
      try {
        const resp = await browser.sendMessage(tabId, { type: 'reddit-bridge/extract', raw });
        if (resp?.ok) return resp.payload;
        lastError = resp?.error || NOT_READY;
      } catch {
        lastError = NOT_READY;
      }
    }
    throw new Error(lastError);
  }

  async function save(payload, rec) {
    const hub = await hubFor(rec);
    const resp = await hub.save(rec?.queuedUrl ? { ...payload, queuedUrl: rec.queuedUrl } : payload);
    const { job } = resp;
    if (jobCompleted(job) && (await store.claimNotify(`${hub.name}:${job.id}`, job.total))) {
      notify(`批次完成 ${job.saved}/${job.total}（${await label(hub)}${job.id}）`);
    }
    return resp;
  }

  const toast = (tabId, text, ok) =>
    browser.sendMessage(tabId, { type: 'reddit-bridge/toast', text, ok }).catch(() => notify(text));

  async function giveUp(tabId, rec, message) {
    await store.setState(tabId, 'failed');
    await hubFor(rec).then((h) => h.fail(rec.queuedUrl, message)).catch(() => {});
    notify(`自動存檔失敗：${rec.queuedUrl}（${message}）`);
    if (rec.auto) await browser.removeTabs([tabId]).catch(() => {});
  }

  async function autoSaveQueued(tab, rec) {
    try {
      const payload = await extract(tab.id, false, retryDelays);
      await save(payload, rec);
      await store.setState(tab.id, 'saved');
    } catch (e) {
      await giveUp(tab.id, rec, userMessage(e));
      return;
    }
    if (rec.auto) await browser.removeTabs([tab.id]).catch(() => {});
  }

  async function autoSaveBrowsed(tab) {
    try {
      const payload = await extract(tab.id, false, retryDelays);
      await save(payload);
    } catch {
      await store.releaseBrowse(tab.id, tab.url);
    }
  }

  async function onTabComplete(tab) {
    if (!tab?.id || !isRedditUrl(tab.url)) return;
    const rec = await store.claimQueued(tab.id);
    if (rec) return autoSaveQueued(tab, rec);
    if (await store.lookup(tab.id)) return;
    if (!pageKind(tab.url) || !(await autoSaveBrowse())) return;
    if (await store.claimBrowse(tab.id, tab.url)) await autoSaveBrowsed(tab);
  }

  // Pull up to `limit` URLs: each hub gets an equal share first, then hubs that filled their share top up the rest.
  // Stateless on purpose: the MV3 service worker is often restarted between batches.
  async function pullUrls(limit) {
    const hubs = await getHubs();
    const picked = [];
    const errors = [];
    const share = Math.max(1, Math.ceil(limit / hubs.length));
    const more = [];
    for (const hub of hubs) {
      if (picked.length >= limit) break;
      try {
        const want = Math.min(share, limit - picked.length);
        const urls = (await hub.next(want))?.urls || [];
        for (const url of urls.filter(isRedditUrl)) picked.push({ hub, url });
        if (hubs.length > 1 && urls.length >= want) more.push(hub);
      } catch (e) {
        errors.push(userMessage(e));
      }
    }
    for (const hub of more) {
      if (picked.length >= limit) break;
      try {
        const urls = (await hub.next(limit - picked.length))?.urls || [];
        for (const url of urls.filter(isRedditUrl)) picked.push({ hub, url });
      } catch (e) {
        errors.push(userMessage(e));
      }
    }
    return { picked, errors, hubCount: hubs.length };
  }

  async function openNextBatch(windowId, { limit = NEXT_MAX, auto = false } = {}) {
    const { picked, errors, hubCount } = await pullUrls(Math.min(NEXT_MAX, limit));
    if (!picked.length) {
      if (!auto) {
        notify(!hubCount ? NO_HUBS : errors.length === hubCount
          ? `取佇列失敗：${errors.join('；')}`
          : '佇列是空的，請先在 Claude 那邊排好要讀的頁面。');
      }
      await refreshBadge();
      return 0;
    }
    const tabs = [];
    for (const { hub, url } of picked) {
      try {
        const tab = await browser.createTab(url, windowId);
        await store.remember(tab.id, url, { hub: hub.name, auto, opened: now() });
        tabs.push(tab);
      } catch (e) {
        // Already popped from the hub queue: report it so the page does not stay pending forever.
        await hub.fail(url, `開分頁失敗：${userMessage(e)}`).catch(() => {});
        notify(`開分頁失敗：${url}（${userMessage(e)}）`);
      }
    }
    if (tabs.length) await browser.groupTabs(tabs.map((t) => t.id), windowId).catch(() => {});
    await refreshBadge();
    for (const t of tabs) {
      const fresh = await browser.getTab(t.id).catch(() => null);
      if (fresh?.status === 'complete') await onTabComplete(fresh);
    }
    return tabs.length;
  }

  // Unattended mode, run from the alarm: drop stuck tabs, then open what fits under AUTO_MAX_OPEN.
  async function autoTick() {
    if (ticking || !(await autoOpen())) return;
    ticking = true;
    try {
      let open = 0;
      for (const rec of await store.list()) {
        if (!rec.auto || !unfinished(rec)) continue;
        if (now() - rec.opened >= STALE_MS) await giveUp(rec.tabId, rec, '頁面載入或擷取逾時');
        else open++;
      }
      if (open >= AUTO_MAX_OPEN) return;
      await openNextBatch(await browser.backgroundWindow(), { limit: AUTO_MAX_OPEN - open, auto: true });
    } finally {
      ticking = false;
    }
  }

  // Register with every hub; one unreachable hub does not stop the others.
  async function handshake() {
    const auto = await autoOpen();
    await Promise.allSettled((await getHubs()).map((h) => h.hello({ auto })));
    await refreshBadge();
  }

  return {
    handshake,
    refreshBadge,
    onTabComplete,
    openNextBatch,
    autoTick,

    async manualSave(tab, raw) {
      const url = tab?.url || tab?.pendingUrl || '';
      if (!tab?.id || !isRedditUrl(url)) {
        notify(`目前分頁不是 www.reddit.com，沒有存檔（${url || '網址還沒載入'}）`);
        return;
      }
      const rec = raw ? null : await store.lookup(tab.id);
      try {
        const payload = await extract(tab.id, raw, []);
        const resp = await save(payload, rec);
        if (rec) await store.setState(tab.id, 'saved');
        const where = await label(await hubFor(rec));
        const progress = resp.job ? `（${resp.job.id} ${resp.job.saved}/${resp.job.total}）` : '';
        await toast(tab.id, `已存到 ${where}inbox：${resp.file}${progress}`, true);
      } catch (e) {
        await toast(tab.id, `reddit-bridge 存檔失敗：${userMessage(e)}`, false);
      }
    },

    async closeGroup() {
      const ids = await browser.groupTabIds();
      if (!ids.length) {
        notify('沒有「reddit 研究」分頁群組可以關。');
        return;
      }
      await browser.removeTabs(ids);
    },

    // A queued tab closed before it saved (by the user, or Alt+W): tell its hub, then drop the record.
    async onTabRemoved(tabId) {
      const rec = await store.lookup(tabId);
      await store.forget(tabId);
      if (unfinished(rec)) await hubFor(rec).then((h) => h.fail(rec.queuedUrl, '分頁在存檔前被關掉')).catch(() => {});
    },
  };
}
