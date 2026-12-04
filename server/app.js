// Builds the HTTP server: API routes, uploads, static frontend and SPA fallback.
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { router } from './routes.js';
import './billing.js';
import './gateways.js';
import { HttpError, readJson, sendJson, serveStatic, sendHtmlFile } from './http.js';
import { uploadRoot } from './services/files.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(here, '..', 'public');

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://local');
    const pathname = url.pathname;
    try {
      if (pathname.startsWith('/api/')) {
        const m = router.match(req.method, pathname);
        if (!m) throw new HttpError(404, 'Not found');
        const body = req.method === 'POST' ? await readJson(req) : {};
        const result = await m.handler({ req, res, params: m.params, body, query: Object.fromEntries(url.searchParams) });
        return sendJson(res, 200, result ?? { ok: true });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
      if (pathname.startsWith('/uploads/')) {
        if (serveStatic(req, res, uploadRoot(), pathname.slice('/uploads/'.length), { maxAge: 86400 })) return;
        throw new HttpError(404, 'Not found');
      }
      if (pathname !== '/' && serveStatic(req, res, publicDir, pathname)) return;
      return sendHtmlFile(res, path.join(publicDir, 'index.html')); // SPA routes: /, /q/:t, /c/:t, /s/:t
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(new Date().toISOString(), req.method, pathname, e);
      if (!res.headersSent) sendJson(res, status, { error: status === 500 ? 'Something went wrong. Please try again.' : e.message });
      else res.end();
    }
  });
}
