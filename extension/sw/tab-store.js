const tabKey = (tabId) => `tab:${tabId}`;
const browseKey = (tabId) => `browse:${tabId}`;
const notifiedKey = (jobId) => `notified:${jobId}`;

export function createTabStore(area) {
  let chain = Promise.resolve();
  const serial = (fn) => {
    const run = chain.then(fn);
    chain = run.catch(() => {});
    return run;
  };
  const read = async (key) => (await area.get(key))[key];

  return {
    remember: (tabId, queuedUrl) => serial(() => area.set({ [tabKey(tabId)]: { queuedUrl, state: 'pending' } })),
    lookup: (tabId) => serial(() => read(tabKey(tabId))),
    forget: (tabId) => serial(() => area.remove([tabKey(tabId), browseKey(tabId)])),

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

    claimNotify: (jobId, total) => serial(async () => {
      if ((await read(notifiedKey(jobId))) === total) return false;
      await area.set({ [notifiedKey(jobId)]: total });
      return true;
    }),
  };
}
