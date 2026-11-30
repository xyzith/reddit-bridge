import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isLocalBase, loadConfig, validHub } from '../extension/sw/config.js';

const storage = (data) => ({ async get(keys) { return Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, data[k]])); } });
const hub = (o) => ({ name: 'pi', base: 'https://r.example.com', secret: 's', ...o });

test('validHub accepts loopback http and any https, nothing else', () => {
  assert.ok(validHub(hub()));
  assert.ok(validHub(hub({ base: 'http://127.0.0.1:41739' })));
  assert.ok(!validHub(hub({ base: 'http://192.0.2.10:41738' })));
  assert.ok(!validHub(hub({ secret: '' })));
  assert.ok(!validHub(hub({ name: ' ' })));
  assert.ok(!validHub(hub({ base: 'nope' })));
  assert.ok(isLocalBase('http://localhost:1') && !isLocalBase('https://127.0.0.1'));
});

test('storage wins over hubs.json; hubs.json is the fallback; invalid entries are dropped', async () => {
  const file = { clientName: 'navi', hubs: [hub({ name: 'file' }), { name: 'bad' }] };
  const fromFile = await loadConfig({ storage: storage({}), fetchFile: async () => file });
  assert.deepEqual(fromFile.hubs.map((h) => h.name), ['file']);
  assert.equal(fromFile.clientName, 'navi');

  const fromStorage = await loadConfig({ storage: storage({ hubs: [hub()], clientName: 'surface' }), fetchFile: async () => file });
  assert.deepEqual(fromStorage.hubs.map((h) => h.name), ['pi']);
  assert.equal(fromStorage.clientName, 'surface');

  const none = await loadConfig({ storage: storage({}), fetchFile: async () => { throw new Error('404'); } });
  assert.deepEqual(none, { hubs: [], clientName: 'edge' });
});
