import os from 'node:os';
import path from 'node:path';
import { createStore } from './store.js';
import { createServer, loadSecret } from './http.js';
import { extRoutes } from './ext.js';
import { mcpRoute } from './mcp.js';
import { createPresence } from './presence.js';

export function createDaemon({ dir, secret, presence = createPresence({ dir }) }) {
  const store = createStore(dir);
  return createServer({ secret, routes: { ...extRoutes(store, presence), '/mcp': mcpRoute(store, presence) } });
}

if (import.meta.main) {
  const home = os.homedir();
  const dir = process.env.REDDIT_INBOX_DIR || path.join(home, '.local/state/reddit-inbox');
  const secretFile = process.env.REDDIT_BRIDGE_SECRET || path.join(home, '.config/reddit-bridge/secret');
  const port = Number(process.env.REDDIT_BRIDGE_PORT || 41738);
  const server = createDaemon({ dir, secret: loadSecret(secretFile) });
  server.listen(port, '127.0.0.1', () => console.log(`reddit-bridge listening on 127.0.0.1:${port}, inbox ${dir}`));
}
