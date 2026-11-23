import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore, exportBasename, postId, slug, writeAtomic } from '../daemon/store.js';

const NOW = new Date('2026-11-23T05:06:07Z');
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'reddit-bridge-store-'));
const makeStore = (dir = tmpDir()) => createStore(dir, { now: () => NOW });
const thread = (over = {}) => ({ kind: 'thread', sub: 'LocalLLaMA', id: 'abc123', url: 'https://www.reddit.com/r/LocalLLaMA/comments/abc123/x/', markdown: '# t\nbody', ...over });

test('exportBasename uses UTC stamp, sanitises sub/id, defaults sub', () => {
  assert.equal(exportBasename({ kind: 'thread', sub: 'Local LLaMA!', id: 'a/b..c' }, NOW), '20261123-050607-thread-LocalLLaMA-abc');
  assert.equal(exportBasename({ kind: 'listing', sub: '' }, NOW), '20261123-050607-listing-reddit');
  assert.equal(slug('../../etc'), 'etc');
});

test('postId extracts reddit post ids', () => {
  assert.equal(postId('https://www.reddit.com/r/x/comments/1AbC9z/title/'), '1abc9z');
  assert.equal(postId('https://www.reddit.com/r/x/'), null);
});

test('writeAtomic leaves no tmp files behind', () => {
  const dir = tmpDir();
  writeAtomic(path.join(dir, 'f.json'), '1');
  writeAtomic(path.join(dir, 'f.json'), '2');
  assert.deepEqual(fs.readdirSync(dir), ['f.json']);
  assert.equal(fs.readFileSync(path.join(dir, 'f.json'), 'utf8'), '2');
});

test('saveExport writes md, raw html, and listing sidecar json', () => {
  const store = makeStore();
  assert.deepEqual(store.saveExport(thread()), { file: '20261123-050607-thread-LocalLLaMA-abc123.md' });
  assert.equal(store.saveExport({ kind: 'raw', sub: 'x', markdown: '<html>' }).file, '20261123-050607-raw-x.html');
  const items = [{ title: 'a' }];
  const { file } = store.saveExport({ kind: 'listing', sub: 'x', url: 'https://www.reddit.com/r/x/', markdown: '# l', items });
  assert.equal(file, '20261123-050607-listing-x.md');
  const meta = JSON.parse(fs.readFileSync(path.join(store.dir, '20261123-050607-listing-x.json'), 'utf8'));
  assert.deepEqual(meta, { url: 'https://www.reddit.com/r/x/', sub: 'x', exported: NOW.toISOString(), items });
});

test('popQueue pops from head, clamps max to 1..10, keeps CLI entries compatible', () => {
  const store = makeStore();
  const urls = Array.from({ length: 13 }, (_, i) => `https://www.reddit.com/r/x/comments/p${i}/`);
  fs.writeFileSync(path.join(store.dir, 'queue.json'), JSON.stringify(urls.map((url) => ({ url, added: '2026-11-23T13:00:00' }))));
  assert.deepEqual(store.popQueue(2), { urls: urls.slice(0, 2), remaining: 11 });
  assert.deepEqual(store.popQueue(0), { urls: urls.slice(2, 3), remaining: 10 });
  assert.deepEqual(store.popQueue(99), { urls: urls.slice(3, 13), remaining: 0 });
  assert.deepEqual(store.popQueue(), { urls: [], remaining: 0 });
});

test('popQueue drops non-reddit entries and survives a corrupt queue', () => {
  const store = makeStore();
  fs.writeFileSync(path.join(store.dir, 'queue.json'), JSON.stringify([{ url: 'https://evil.example/' }, { url: 'https://www.reddit.com/a' }]));
  assert.deepEqual(store.popQueue(), { urls: ['https://www.reddit.com/a'], remaining: 0 });
  fs.writeFileSync(path.join(store.dir, 'queue.json'), '{not json');
  assert.deepEqual(store.popQueue(), { urls: [], remaining: 0 });
});

test('createJob + addPages queue with job field and dedup within job', () => {
  const store = makeStore();
  const job = store.createJob('q?');
  assert.match(job.id, /^20261123-0506-[0-9a-f]{4}$/);
  const a = 'https://www.reddit.com/r/x/comments/aaa/';
  const b = 'https://www.reddit.com/r/x/comments/bbb/';
  store.enqueue([b]);
  const r = store.addPages(job.id, [a, b]);
  assert.deepEqual(r.added, [a, b]);
  const again = store.addPages(job.id, [a]);
  assert.deepEqual([again.added, again.requeued, again.skipped], [[], [a], []]);
  assert.deepEqual(store.readQueue().map((e) => [e.url, e.job]), [[b, undefined], [a, job.id]]);
  assert.equal(store.loadJob(job.id).pages.length, 2);
});

test('job ids are validated before touching the filesystem', () => {
  const store = makeStore();
  assert.throws(() => store.loadJob('../queue'), /無效的 job id/);
  assert.throws(() => store.closeJob('x/../../y'), /無效的 job id/);
});

test('saveExport matches job page by queuedUrl, then by post id; saved reaches total', () => {
  const store = makeStore();
  const job = store.createJob('q');
  const search = 'https://www.reddit.com/search/?q=x&type=posts';
  const post = 'https://www.reddit.com/r/LocalLLaMA/comments/abc123/x/';
  store.addPages(job.id, [search, post]);

  const first = store.saveExport({ kind: 'listing', sub: 'reddit', url: 'https://www.reddit.com/search/?q=x&type=posts&sort=new', markdown: '# s', queuedUrl: search });
  assert.deepEqual(first.job, { id: job.id, saved: 1, total: 2 });

  const second = store.saveExport(thread({ url: 'https://www.reddit.com/r/LocalLLaMA/comments/abc123/renamed_title/' }));
  assert.deepEqual(second.job, { id: job.id, saved: 2, total: 2 });
  assert.equal(store.loadJob(job.id).pages[1].file, second.file);

  const again = store.saveExport(thread());
  assert.deepEqual(again.job, { id: job.id, saved: 2, total: 2 });
});

test('saves do not attach to closed jobs or unrelated pages', () => {
  const store = makeStore();
  const job = store.createJob('q');
  store.addPages(job.id, ['https://www.reddit.com/r/x/comments/abc123/']);
  assert.equal(store.saveExport(thread({ id: 'zzz', url: 'https://www.reddit.com/r/x/comments/zzz/' })).job, undefined);
  store.closeJob(job.id);
  assert.equal(store.saveExport(thread()).job, undefined);
  assert.deepEqual(store.listJobs(), []);
});

test('readExport: newest md by id/sub/url, raw html only by exact name, no traversal', () => {
  const dir = tmpDir();
  for (const [name, body] of [
    ['20261101-000000-thread-x-abc123.md', 'old'],
    ['20261102-000000-thread-x-abc123.md', 'new'],
    ['20261103-000000-raw-x.html', '<html>'],
    ['20261103-000000-listing-x.json', '{}'],
  ]) fs.writeFileSync(path.join(dir, name), body);
  const store = makeStore(dir);
  assert.equal(store.readExport('abc123').text, 'new');
  assert.equal(store.readExport('https://www.reddit.com/r/x/comments/abc123/t/').text, 'new');
  assert.equal(store.readExport('https://www.reddit.com/r/x/').file, '20261102-000000-thread-x-abc123.md');
  assert.equal(store.readExport('20261101-000000-thread-x-abc123.md').text, 'old');
  assert.equal(store.readExport('raw'), null);
  assert.equal(store.readExport('20261103-000000-raw-x.html').text, '<html>');
  assert.equal(store.readExport('../../etc/passwd'), null);
  assert.equal(store.readExport('queue.json'), null);
});

test('listExports lists newest first with first line', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, '20261101-000000-thread-x-a.md'), '\n# Title A\nbody');
  fs.writeFileSync(path.join(dir, '20261102-000000-raw-x.html'), '<html>');
  fs.writeFileSync(path.join(dir, 'queue.json'), '[]');
  const rows = makeStore(dir).listExports(20);
  assert.deepEqual(rows, [
    { file: '20261102-000000-raw-x.html', firstLine: '(raw HTML)' },
    { file: '20261101-000000-thread-x-a.md', firstLine: '# Title A' },
  ]);
});

test('same-second exports without an id get distinct file names', () => {
  const store = makeStore();
  const a = store.saveExport({ kind: 'listing', sub: 'mcp', markdown: 'a', items: [] });
  const b = store.saveExport({ kind: 'listing', sub: 'mcp', markdown: 'b', items: [] });
  assert.equal(a.file, '20261123-050607-listing-mcp.md');
  assert.equal(b.file, '20261123-050607_2-listing-mcp.md');
  assert.ok(fs.existsSync(path.join(store.dir, '20261123-050607_2-listing-mcp.json')));
});

test('queueing an unsaved job page again puts it back in the queue; saved pages are skipped', () => {
  const store = makeStore();
  const job = store.createJob('q');
  const [lost, done] = ['https://www.reddit.com/r/mcp/comments/lost1/x/', 'https://www.reddit.com/r/mcp/comments/done1/y/'];
  store.addPages(job.id, [lost, done]);
  store.popQueue(10);
  store.saveExport(thread({ id: 'done1', url: done, queuedUrl: done }));
  const r = store.addPages(job.id, [lost, done]);
  assert.deepEqual(r.requeued, [lost]);
  assert.deepEqual(r.skipped, [done]);
  assert.deepEqual(store.popQueue(10).urls, [lost]);
});
