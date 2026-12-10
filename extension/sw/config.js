// Hub list and client name. Edited on the options page (chrome.storage.local); until that has been saved once,
// an optional extension/hubs.json (gitignored, same shape) is used, so a WSL setup can be scripted.
export const DEFAULT_CLIENT = 'edge';

export function isLocalBase(base) {
  try {
    const { protocol, hostname } = new URL(base);
    return protocol === 'http:' && (hostname === '127.0.0.1' || hostname === 'localhost');
  } catch {
    return false;
  }
}

export function validHub(h) {
  if (!h || typeof h !== 'object') return false;
  if (typeof h.name !== 'string' || !h.name.trim() || typeof h.secret !== 'string' || !h.secret) return false;
  try {
    const u = new URL(h.base);
    return isLocalBase(h.base) || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export async function loadConfig({ storage, fetchFile }) {
  const { hubs, clientName } = await storage.get(['hubs', 'clientName']);
  let list = hubs;
  let file = {};
  if (!Array.isArray(list)) {
    file = (await fetchFile().catch(() => null)) ?? {};
    list = Array.isArray(file) ? file : file.hubs;
  }
  return {
    hubs: (Array.isArray(list) ? list : []).filter(validHub),
    clientName: (clientName || file.clientName || DEFAULT_CLIENT).trim(),
  };
}
