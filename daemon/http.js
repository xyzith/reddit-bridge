import fs from 'node:fs';
import http from 'node:http';
import crypto from 'node:crypto';

export const EXT_BODY_LIMIT = 16 * 1024 * 1024;
export const MCP_BODY_LIMIT = 1024 * 1024;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function loadSecret(file) {
  const secret = fs.readFileSync(file, 'utf8').trim();
  if (!secret) throw new Error(`secret 檔是空的：${file}`);
  return Buffer.from(secret);
}

export function checkAuth(req, secret) {
  const provided = Buffer.from(String(req.headers['x-auth'] ?? ''));
  return provided.length === secret.length && crypto.timingSafeEqual(provided, secret);
}

export function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let aborted = false;
    const chunks = [];
    req.on('data', (c) => {
      if (aborted) return;
      size += c.length;
      if (size > maxBytes) {
        aborted = true;
        // Drain instead of destroy so the 413 response can still be flushed.
        req.resume();
        reject(new HttpError(413, 'body too large'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (aborted) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new HttpError(400, 'invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

export function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length });
  res.end(body);
}

function applyCors(req, res) {
  const origin = req.headers.origin;
  if (origin?.startsWith('chrome-extension://')) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'X-Auth, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version');
}

export function createServer({ secret, routes, log = console }) {
  return http.createServer(async (req, res) => {
    applyCors(req, res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return;
    }
    if (!checkAuth(req, secret)) return sendJson(res, 403, { error: 'bad auth' });
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const route = routes[pathname];
    if (!route) return sendJson(res, 404, { error: 'not found' });
    try {
      await route(req, res);
    } catch (e) {
      if (e instanceof HttpError) {
        if (!res.headersSent) sendJson(res, e.status, { error: e.message });
        return;
      }
      log.error('handler failed', pathname, e);
      if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
    }
  });
}
