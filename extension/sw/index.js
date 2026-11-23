import { SECRET } from '../secret.js';
import { createController } from './controller.js';
import { createHubClient } from './hub-client.js';
import { GROUP_TITLE } from './pages.js';
import { createTabStore } from './tab-store.js';

const DAEMON_BASE = 'http://127.0.0.1:51738';
const BADGE_ALARM = 'reddit-bridge-badge';
const ICON =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const browser = {
  createTab: (url, windowId) => chrome.tabs.create({ url, windowId, active: false }),
  getTab: (tabId) => chrome.tabs.get(tabId),
  sendMessage: (tabId, msg) => chrome.tabs.sendMessage(tabId, msg),
  async groupTabs(tabIds, windowId) {
    const [existing] = await chrome.tabGroups.query({ windowId, title: GROUP_TITLE });
    if (existing) return chrome.tabs.group({ tabIds, groupId: existing.id });
    const groupId = await chrome.tabs.group({ tabIds, createProperties: { windowId } });
    await chrome.tabGroups.update(groupId, { title: GROUP_TITLE, color: 'orange', collapsed: false });
    return groupId;
  },
  async groupTabIds() {
    const groups = await chrome.tabGroups.query({ title: GROUP_TITLE });
    const tabs = await Promise.all(groups.map((g) => chrome.tabs.query({ groupId: g.id })));
    return tabs.flat().map((t) => t.id);
  },
  removeTabs: (tabIds) => chrome.tabs.remove(tabIds),
};

const controller = createController({
  hub: createHubClient({ base: DAEMON_BASE, secret: SECRET }),
  browser,
  store: createTabStore(chrome.storage.session),
  notify: (message) =>
    chrome.notifications.create({ type: 'basic', iconUrl: ICON, title: 'reddit-bridge', message }),
  async setBadge({ text, title, error }) {
    await chrome.action.setBadgeBackgroundColor({ color: error ? '#c62828' : '#ff4500' });
    await chrome.action.setBadgeText({ text });
    await chrome.action.setTitle({ title: `reddit-bridge：${title}` });
  },
  autoSaveBrowse: async () => (await chrome.storage.local.get('autoSaveBrowse')).autoSaveBrowse === true,
});

async function windowOf(tab) {
  return tab?.windowId ?? (await chrome.windows.getLastFocused()).id;
}

async function ensureAlarm() {
  if (!(await chrome.alarms.get(BADGE_ALARM))) chrome.alarms.create(BADGE_ALARM, { periodInMinutes: 1 });
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command === 'save-page') await controller.manualSave(tab, false);
  if (command === 'save-raw') await controller.manualSave(tab, true);
  if (command === 'open-next-batch') await controller.openNextBatch(await windowOf(tab));
  if (command === 'close-research-group') await controller.closeGroup();
  await controller.refreshBadge();
});

chrome.action.onClicked.addListener(async (tab) => controller.openNextBatch(await windowOf(tab)));

chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' || (changeInfo.url && tab.status === 'complete')) {
    controller.onTabComplete(tab);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => controller.onTabRemoved(tabId));

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === BADGE_ALARM) controller.refreshBadge();
});

chrome.runtime.onInstalled.addListener(() => controller.refreshBadge());
chrome.runtime.onStartup.addListener(() => controller.refreshBadge());
ensureAlarm();
