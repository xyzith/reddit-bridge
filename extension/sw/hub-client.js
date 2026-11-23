export const NEXT_MAX = 10;

export function createHubClient({ base, secret, fetchImpl = fetch }) {
  async function post(path, body) {
    let res;
    try {
      res = await fetchImpl(base + path, {
        method: 'POST',
        headers: { 'X-Auth': secret, 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      });
    } catch (e) {
      throw hubError(`unreachable: ${e?.message ?? e}`, '連不到 reddit-bridge daemon（systemctl --user status reddit-bridge）');
    }
    if (res.status === 403) throw hubError('bad auth', '認證失敗，請檢查 extension/secret.js');
    if (res.status === 413) throw hubError('payload too large', '頁面太大，超過 daemon 上限 16MB');
    if (!res.ok) throw hubError(`status ${res.status}`, `daemon 回應錯誤 ${res.status}`);
    return res.json();
  }

  return {
    save: (payload) => post('/ext/save', payload),
    next: (max = NEXT_MAX) => post('/ext/next', { max }),
    status: () => post('/ext/status', {}),
  };
}

function hubError(message, userMessage) {
  const err = new Error(`reddit-bridge ${message}`);
  err.userMessage = userMessage;
  return err;
}
