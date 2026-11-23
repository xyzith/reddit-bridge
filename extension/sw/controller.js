import { NEXT_MAX } from './hub-client.js';
import { badgeText, isRedditUrl, jobCompleted, pageKind } from './pages.js';

export const RETRY_DELAYS_MS = [500, 1000, 2000, 3000, 5000];
const NOT_READY = '分頁的擷取腳本還沒載入，請重新整理（F5）後再試';

export function createController({
  hub, browser, store, notify, setBadge,
  autoSaveBrowse = async () => false,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  retryDelays = RETRY_DELAYS_MS,
}) {
  const userMessage = (e) => e?.userMessage || e?.message || String(e);

  async function refreshBadge() {
    try {
      const { queued } = await hub.status();
      await setBadge({ text: badgeText(queued), title: queued ? `佇列還有 ${queued} 頁` : '佇列是空的' });
    } catch (e) {
      await setBadge({ text: '!', title: userMessage(e), error: true });
    }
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

  async function save(payload, queuedUrl) {
    const resp = await hub.save(queuedUrl ? { ...payload, queuedUrl } : payload);
    const { job } = resp;
    if (jobCompleted(job) && (await store.claimNotify(job.id, job.total))) {
      notify(`批次完成 ${job.saved}/${job.total}（${job.id}）`);
    }
    return resp;
  }

  const toast = (tabId, text, ok) =>
    browser.sendMessage(tabId, { type: 'reddit-bridge/toast', text, ok }).catch(() => notify(text));

  async function autoSaveQueued(tab, rec) {
    try {
      const payload = await extract(tab.id, false, retryDelays);
      await save(payload, rec.queuedUrl);
      await store.setState(tab.id, 'saved');
    } catch (e) {
      await store.setState(tab.id, 'failed');
      notify(`自動存檔失敗：${rec.queuedUrl}（${userMessage(e)}）`);
    }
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

  return {
    refreshBadge,
    onTabComplete,

    async openNextBatch(windowId) {
      let next;
      try {
        next = await hub.next(NEXT_MAX);
      } catch (e) {
        notify(`取佇列失敗：${userMessage(e)}`);
        return;
      }
      const urls = (next?.urls || []).filter(isRedditUrl).slice(0, NEXT_MAX);
      if (!urls.length) {
        notify('佇列是空的，請先在 Claude 那邊排好要讀的頁面。');
        await refreshBadge();
        return;
      }
      const tabs = [];
      for (const url of urls) {
        const tab = await browser.createTab(url, windowId);
        await store.remember(tab.id, url);
        tabs.push(tab);
      }
      await browser.groupTabs(tabs.map((t) => t.id), windowId);
      await refreshBadge();
      for (const t of tabs) {
        const fresh = await browser.getTab(t.id).catch(() => null);
        if (fresh?.status === 'complete') await onTabComplete(fresh);
      }
    },

    async manualSave(tab, raw) {
      const url = tab?.url || tab?.pendingUrl || '';
      if (!tab?.id || !isRedditUrl(url)) {
        notify(`目前分頁不是 www.reddit.com，沒有存檔（${url || '網址還沒載入'}）`);
        return;
      }
      const rec = raw ? null : await store.lookup(tab.id);
      try {
        const payload = await extract(tab.id, raw, []);
        const resp = await save(payload, rec?.queuedUrl);
        if (rec) await store.setState(tab.id, 'saved');
        const progress = resp.job ? `（${resp.job.id} ${resp.job.saved}/${resp.job.total}）` : '';
        await toast(tab.id, `已存到 inbox：${resp.file}${progress}`, true);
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

    onTabRemoved: (tabId) => store.forget(tabId),
  };
}
