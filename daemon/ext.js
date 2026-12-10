import { KINDS, jobSummary } from './store.js';
import { EXT_BODY_LIMIT, HttpError, readJsonBody, sendJson } from './http.js';

async function postBody(req) {
  if (req.method !== 'POST') throw new HttpError(405, 'POST only');
  const body = await readJsonBody(req, EXT_BODY_LIMIT);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'body must be a JSON object');
  return body;
}

export function extRoutes(store, presence) {
  return {
    '/ext/save': async (req, res) => {
      const body = await postBody(req);
      if (!KINDS.has(body.kind)) throw new HttpError(400, 'kind must be thread, listing or raw');
      if (typeof body.markdown !== 'string' || !body.markdown) throw new HttpError(400, 'markdown is required');
      sendJson(res, 200, store.saveExport(body));
    },
    '/ext/next': async (req, res) => {
      const body = await postBody(req);
      presence.touch({ client: body.client });
      sendJson(res, 200, store.popQueue(typeof body.max === 'number' ? body.max : undefined));
    },
    '/ext/fail': async (req, res) => {
      const body = await postBody(req);
      if (typeof body.queuedUrl !== 'string' || !body.queuedUrl) throw new HttpError(400, 'queuedUrl is required');
      sendJson(res, 200, store.failPage(body.queuedUrl, body.error));
    },
    '/ext/hello': async (req, res) => {
      const body = await postBody(req);
      sendJson(res, 200, { ...presence.hello(body), queued: store.readQueue().length });
    },
    '/ext/status': async (req, res) => {
      presence.touch(await postBody(req));
      sendJson(res, 200, { queued: store.readQueue().length, jobs: store.listJobs().map(jobSummary) });
    },
  };
}
