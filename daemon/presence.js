import fs from 'node:fs';
import path from 'node:path';
import { writeAtomic } from './store.js';

// Registry of browser clients (Edge extensions) that pull from this hub, keyed by the name they report.
// A client registers with /ext/hello; every poll after that is a heartbeat. With a dir the registry
// (name, version, auto, last seen) is kept in clients.json so it survives a daemon restart.
export const ONLINE_MS = 3 * 60 * 1000;
const FILE = 'clients.json';

const clientName = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 40) : 'edge');

export function createPresence({ dir, now = () => Date.now() } = {}) {
  const file = dir ? path.join(dir, FILE) : null;
  const clients = new Map();
  if (file) {
    try {
      for (const c of JSON.parse(fs.readFileSync(file, 'utf8'))) if (c?.name) clients.set(c.name, c);
    } catch {
      // no registry yet
    }
  }
  const persist = () => {
    if (!file) return;
    fs.mkdirSync(dir, { recursive: true });
    writeAtomic(file, JSON.stringify([...clients.values()], null, 2));
  };

  function touch(body = {}) {
    const name = clientName(body.client);
    const prev = clients.get(name);
    const auto = typeof body.auto === 'boolean' ? body.auto : (prev?.auto ?? false);
    clients.set(name, { ...prev, name, auto, seen: now() });
    // Persist only when something besides the heartbeat time changed.
    if (!prev || prev.auto !== auto) persist();
  }

  return {
    touch,
    hello(body = {}) {
      const name = clientName(body.client);
      const version = typeof body.version === 'string' ? body.version.slice(0, 20) : undefined;
      clients.set(name, { ...clients.get(name), name, version, auto: body.auto === true, seen: now(), registered: now() });
      persist();
      return { client: name };
    },
    state() {
      const t = now();
      const list = [...clients.values()].map((c) => ({ ...c, online: t - c.seen < ONLINE_MS }));
      const online = list.filter((c) => c.online);
      return {
        online: online.length > 0,
        auto: online.some((c) => c.auto),
        seen: list.reduce((m, c) => Math.max(m, c.seen), 0) || null,
        clients: list,
      };
    },
  };
}
