const TAB_PREFIX = 'tab:';
const tabKey = (tabId) => `${TAB_PREFIX}${tabId}`;
const browseKey = (tabId) => `browse:${tabId}`;
const notifiedKey = (key) => `notified:${key}`;

export function createTabStore(area) {
  let chain = Promise.resolve();
  const serial = (fn) => {
    const run = chain.then(fn);
    chain = run.catch(() => {});
    return run;
  };
  const read = async (key) => (await area.get(key))[key];

  return {
    // hub: name of the hub that queued the URL; auto: opened unattended, so close it when done.
    remember: (tabId, queuedUrl, { hub, auto = false, opened = Date.now() } = {}) =>
      serial(() => area.set({ [tabKey(tabId)]: { queuedUrl, hub, auto, opened, state: 'pending' } })),
    lookup: (tabId) => serial(() => read(tabKey(tabId))),
    forget: (tabId) => serial(() => area.remove([tabKey(tabId), browseKey(tabId)])),
    list: () => serial(async () => {
      const all = await area.get(null);
      return Object.entries(all)
        .filter(([k]) => k.startsWith(TAB_PREFIX))
        .map(([k, rec]) => ({ tabId: Number(k.slice(TAB_PREFIX.length)), ...rec }));
    }),

    claimQueued: (tabId) => serial(async () => {
      const rec = await read(tabKey(tabId));
      if (!rec || rec.state === 'saving' || rec.state === 'saved') return null;
      await area.set({ [tabKey(tabId)]: { ...rec, state: 'saving' } });
      return rec;
    }),
    setState: (tabId, state) => serial(async () => {
      const rec = await read(tabKey(tabId));
      if (rec) await area.set({ [tabKey(tabId)]: { ...rec, state } });
    }),

    claimBrowse: (tabId, url) => serial(async () => {
      if ((await read(browseKey(tabId))) === url) return false;
      await area.set({ [browseKey(tabId)]: url });
      return true;
    }),
    releaseBrowse: (tabId, url) => serial(async () => {
      if ((await read(browseKey(tabId))) === url) await area.remove([browseKey(tabId)]);
    }),

    claimNotify: (key, total) => serial(async () => {
      if ((await read(notifiedKey(key))) === total) return false;
      await area.set({ [notifiedKey(key)]: total });
      return true;
    }),
  };
}
