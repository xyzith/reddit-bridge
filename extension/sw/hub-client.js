export const NEXT_MAX = 10;

// One requester hub (a reddit-bridge daemon). `name` shows in messages; the secret is that hub's own.
// cfId / cfSecret: a Cloudflare Access service token, for a hub published through a Cloudflare tunnel.
// client: this browser's name, reported to the hub so it can tell requesters which clients are online.
export function createHubClient({ name = 'daemon', base, secret, cfId, cfSecret, client, version, fetchImpl = fetch }) {
  const root = String(base ?? '').replace(/\/+$/, '');
  const headers = { 'X-Auth': secret, 'Content-Type': 'application/json' };
  if (cfId && cfSecret) Object.assign(headers, { 'CF-Access-Client-Id': cfId, 'CF-Access-Client-Secret': cfSecret });

  async function post(path, body) {
    let res;
    try {
      // manual: Cloudflare Access answers a missing/bad token with a redirect to its login page.
      res = await fetchImpl(root + path, { method: 'POST', headers, body: JSON.stringify(body ?? {}), redirect: 'manual' });
    } catch (e) {
      throw hubError(`unreachable: ${e?.message ?? e}`, `連不到 ${name} 的 reddit-bridge daemon（${root}）`);
    }
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
      throw hubError('access redirect', `${name} 被 Cloudflare Access 擋下，請檢查 service token`);
    }
    if (res.status === 403) throw hubError('bad auth', `${name} 認證失敗，請檢查 secret${cfId ? ' 與 Cloudflare service token' : ''}`);
    if (res.status === 413) throw hubError('payload too large', '頁面太大，超過 daemon 上限 16MB');
    if (!res.ok) throw hubError(`status ${res.status}`, `${name} daemon 回應錯誤 ${res.status}`);
    try {
      return await res.json();
    } catch {
      throw hubError('not json', `${name} 回的不是 reddit-bridge 的回應，請檢查網址`);
    }
  }

  return {
    name,
    // Handshake: register this client with the hub (on startup and whenever settings change).
    hello: (body = {}) => post('/ext/hello', { ...body, ...(client ? { client } : {}), ...(version ? { version } : {}) }),
    save: (payload) => post('/ext/save', payload),
    next: (max = NEXT_MAX) => post('/ext/next', { max, ...(client ? { client } : {}) }),
    status: (body = {}) => post('/ext/status', { ...body, ...(client ? { client } : {}) }),
    fail: (queuedUrl, error) => post('/ext/fail', { queuedUrl, error }),
  };
}

function hubError(message, userMessage) {
  const err = new Error(`reddit-bridge ${message}`);
  err.userMessage = userMessage;
  return err;
}
