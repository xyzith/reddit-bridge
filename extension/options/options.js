import { isLocalBase, loadConfig, validHub } from '../sw/config.js';

const KEYS = ['autoSaveBrowse', 'autoOpen'];
const FIELDS = ['name', 'base', 'secret', 'cfId', 'cfSecret'];
const $ = (id) => document.getElementById(id);
const hubsEl = $('hubs');

function show(el, text, error = false) {
  el.textContent = text;
  el.classList.toggle('error', error);
}

function addHubRow(hub = {}) {
  const node = $('hubTemplate').content.firstElementChild.cloneNode(true);
  for (const k of FIELDS) node.querySelector(`[data-k=${k}]`).value = hub[k] ?? '';
  node.querySelector('[data-act=remove]').addEventListener('click', () => node.remove());
  node.querySelector('[data-act=up]').addEventListener('click', () => node.previousElementSibling?.before(node));
  hubsEl.append(node);
}

function readHubs() {
  return [...hubsEl.children].map((node) => {
    const hub = {};
    for (const k of FIELDS) {
      const v = node.querySelector(`[data-k=${k}]`).value.trim();
      if (v) hub[k] = v;
    }
    if (hub.base) hub.base = hub.base.replace(/\/+$/, '');
    return hub;
  });
}

const config = await loadConfig({
  storage: chrome.storage.local,
  fetchFile: async () => (await fetch(chrome.runtime.getURL('hubs.json'))).json(),
});
$('clientName').value = config.clientName;
config.hubs.forEach(addHubRow);
if (!config.hubs.length) addHubRow({ name: 'local', base: 'http://127.0.0.1:41738' });

$('addHub').addEventListener('click', () => addHubRow());

$('saveHubs').addEventListener('click', () => {
  const hubs = readHubs();
  const bad = hubs.filter((h) => !validHub(h));
  if (bad.length) {
    show($('hubStatus'), '每個 hub 都要有名稱、secret，網址要是 http://127.0.0.1 或 https://', true);
    return;
  }
  if (new Set(hubs.map((h) => h.name)).size !== hubs.length) {
    show($('hubStatus'), 'hub 名稱不能重複', true);
    return;
  }
  const origins = [...new Set(hubs.filter((h) => !isLocalBase(h.base)).map((h) => `${new URL(h.base).origin}/*`))];
  // permissions.request must run inside the click, before any await.
  const granted = origins.length ? chrome.permissions.request({ origins }) : Promise.resolve(true);
  granted
    .then(async (ok) => {
      if (!ok) throw new Error('沒有取得遠端 hub 網址的存取權限');
      await chrome.storage.local.set({ hubs, clientName: $('clientName').value.trim() || 'edge' });
      show($('hubStatus'), `已儲存 ${hubs.length} 個 hub`);
    })
    .catch((e) => show($('hubStatus'), `儲存失敗：${e.message}`, true));
});

const values = await chrome.storage.local.get(KEYS);
for (const key of KEYS) {
  const box = $(key);
  box.checked = values[key] === true;
  box.addEventListener('change', async () => {
    await chrome.storage.local.set({ [key]: box.checked });
    show($('status'), `${box.nextElementSibling.textContent}：${box.checked ? '已開啟' : '已關閉'}`);
  });
}
