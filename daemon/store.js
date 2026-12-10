import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const KINDS = new Set(['thread', 'listing', 'raw']);
export const MAX_BATCH = 10;
const QUEUE_FILE = 'queue.json';
const JOBS_DIR = 'jobs';
const REDDIT_URL = /^https:\/\/www\.reddit\.com\//;
const JOB_ID = /^\d{8}-\d{4}-[0-9a-f]{4}$/;
const EXPORT_FILE = /^\d{8}-\d{6}-.+\.(md|html)$/;

let tmpCounter = 0;

export const isRedditUrl = (u) => typeof u === 'string' && REDDIT_URL.test(u);
export const isJobId = (id) => typeof id === 'string' && JOB_ID.test(id);

export function slug(s, max = 40) {
  return String(s ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, max);
}

export function postId(url) {
  return /\/comments\/([a-z0-9]+)/i.exec(String(url ?? ''))?.[1]?.toLowerCase() ?? null;
}

export function exportBasename({ kind, sub, id }, now = new Date(), dup = 1) {
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-') + (dup > 1 ? `_${dup}` : '');
  return [stamp, kind, slug(sub) || 'reddit', slug(id)].filter(Boolean).join('-');
}

export function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.${++tmpCounter}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

const countSaved = (job) => job.pages.filter((p) => p.savedAt).length;
export const jobSummary = (job) => ({
  id: job.id,
  question: job.question,
  saved: countSaved(job),
  total: job.pages.length,
});

export function createStore(dir, { now = () => new Date() } = {}) {
  const queueFile = path.join(dir, QUEUE_FILE);
  const jobsDir = path.join(dir, JOBS_DIR);
  const jobFile = (id) => {
    if (!isJobId(id)) throw new Error(`無效的 job id：${id}`);
    return path.join(jobsDir, `${id}.json`);
  };

  function readQueue() {
    const q = readJson(queueFile, []);
    return Array.isArray(q) ? q.filter((e) => e && typeof e.url === 'string') : [];
  }

  function writeQueue(queue) {
    fs.mkdirSync(dir, { recursive: true });
    writeAtomic(queueFile, JSON.stringify(queue, null, 2));
  }

  function popQueue(max) {
    const n = Number.isFinite(max) ? Math.min(MAX_BATCH, Math.max(1, Math.trunc(max))) : MAX_BATCH;
    const queue = readQueue();
    const taken = queue.splice(0, n);
    if (taken.length) writeQueue(queue);
    return { urls: taken.map((e) => e.url).filter(isRedditUrl), remaining: queue.length };
  }

  function enqueue(urls, jobId) {
    const queue = readQueue();
    const added = now().toISOString();
    queue.push(...urls.map((url) => ({ url, added, ...(jobId ? { job: jobId } : {}) })));
    writeQueue(queue);
    return queue.length;
  }

  function loadJob(id) {
    const job = readJson(jobFile(id), null);
    if (!job || !Array.isArray(job.pages)) throw new Error(`找不到 job：${id}`);
    return job;
  }

  function saveJob(job) {
    fs.mkdirSync(jobsDir, { recursive: true });
    writeAtomic(jobFile(job.id), JSON.stringify(job, null, 2));
  }

  function listJobs({ open = true } = {}) {
    let names;
    try {
      names = fs.readdirSync(jobsDir);
    } catch {
      return [];
    }
    return names
      .filter((n) => n.endsWith('.json') && isJobId(n.slice(0, -5)))
      .sort()
      .map((n) => readJson(path.join(jobsDir, n), null))
      .filter((j) => j && Array.isArray(j.pages) && (!open || !j.closed));
  }

  function createJob(question) {
    const t = now();
    const stamp = t.toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
    let id;
    do id = `${stamp}-${crypto.randomBytes(2).toString('hex')}`;
    while (fs.existsSync(jobFile(id)));
    const job = { id, question, created: t.toISOString(), closed: false, pages: [] };
    saveJob(job);
    return job;
  }

  function addPages(jobId, urls) {
    const job = loadJob(jobId);
    if (job.closed) throw new Error(`job ${jobId} 已關閉`);
    const byUrl = new Map(job.pages.map((p) => [p.url, p]));
    const unique = [...new Set(urls)];
    const added = unique.filter((u) => !byUrl.has(u));
    const requeued = unique.filter((u) => byUrl.has(u) && !byUrl.get(u).savedAt);
    for (const u of requeued) {
      const page = byUrl.get(u);
      delete page.failedAt;
      delete page.error;
    }
    if (added.length) {
      const queued = now().toISOString();
      job.pages.push(...added.map((url) => ({ url, queued })));
    }
    if (added.length || requeued.length) saveJob(job);
    const inQueue = new Set(readQueue().map((e) => e.url));
    const fresh = [...added, ...requeued].filter((u) => !inQueue.has(u));
    if (fresh.length) enqueue(fresh, jobId);
    const skipped = unique.filter((u) => !added.includes(u) && !requeued.includes(u));
    return { job, added, requeued, skipped };
  }

  function findPage(queuedUrl, url) {
    const jobs = listJobs();
    const pick = (test) => {
      const hits = jobs.flatMap((job) => job.pages.filter(test).map((page) => ({ job, page })));
      return hits.find((h) => !h.page.savedAt) ?? hits[0] ?? null;
    };
    if (queuedUrl) {
      const hit = pick((p) => p.url === queuedUrl);
      if (hit) return hit;
    }
    const id = postId(queuedUrl) ?? postId(url);
    return id ? pick((p) => postId(p.url) === id) : null;
  }

  function saveExport(payload) {
    const t = now();
    fs.mkdirSync(dir, { recursive: true });
    const ext = payload.kind === 'raw' ? 'html' : 'md';
    let base = exportBasename(payload, t);
    for (let n = 2; fs.existsSync(path.join(dir, `${base}.${ext}`)); n++) base = exportBasename(payload, t, n);
    const file = `${base}.${ext}`;
    writeAtomic(path.join(dir, file), payload.markdown);
    if (payload.kind === 'listing' && Array.isArray(payload.items)) {
      const meta = { url: payload.url, sub: payload.sub, exported: t.toISOString(), items: payload.items };
      writeAtomic(path.join(dir, `${base}.json`), JSON.stringify(meta));
    }
    const hit = payload.kind === 'raw' ? null : findPage(payload.queuedUrl, payload.url);
    if (!hit) return { file };
    Object.assign(hit.page, { savedAt: t.toISOString(), file });
    delete hit.page.failedAt;
    delete hit.page.error;
    saveJob(hit.job);
    const { id, saved, total } = jobSummary(hit.job);
    return { file, job: { id, saved, total } };
  }

  // The client could not open or extract a queued page; record it so job_status shows it.
  function failPage(queuedUrl, error) {
    const hit = findPage(queuedUrl, null);
    if (!hit || hit.page.savedAt) return { job: null };
    Object.assign(hit.page, { failedAt: now().toISOString(), error: String(error ?? '').slice(0, 300) });
    saveJob(hit.job);
    return { job: hit.job.id };
  }

  function listExportFiles() {
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch {
      return [];
    }
    return names.filter((n) => EXPORT_FILE.test(n) && !n.endsWith('.tmp')).sort().reverse();
  }

  function exportNeedle(target) {
    const t = String(target ?? '').trim();
    const sub = /^(?:https?:\/\/[^/]+)?\/?r\/([A-Za-z0-9_]+)\/?$/.exec(t);
    return postId(t) ?? sub?.[1] ?? t;
  }

  function readExport(target) {
    const files = listExportFiles();
    if (files.includes(target)) {
      return { file: target, text: fs.readFileSync(path.join(dir, target), 'utf8') };
    }
    const needle = exportNeedle(target);
    if (!needle) return null;
    const file = files.find((n) => n.endsWith('.md') && n.includes(needle));
    return file ? { file, text: fs.readFileSync(path.join(dir, file), 'utf8') } : null;
  }

  function listExports(limit = 20) {
    return listExportFiles()
      .slice(0, limit)
      .map((file) => {
        if (file.endsWith('.html')) return { file, firstLine: '(raw HTML)' };
        const text = fs.readFileSync(path.join(dir, file), 'utf8');
        return { file, firstLine: text.split('\n').find((l) => l.trim()) ?? '' };
      });
  }

  function closeJob(id) {
    const job = loadJob(id);
    job.closed = true;
    saveJob(job);
    return job;
  }

  return {
    dir,
    readQueue,
    popQueue,
    enqueue,
    createJob,
    loadJob,
    listJobs,
    addPages,
    saveExport,
    failPage,
    readExport,
    listExports,
    closeJob,
  };
}
