/** Server and pages at one address: what belongs to the server goes there, the rest to the pages. */
import { createServer, request } from 'node:http';

const SERVER = /^\/(v1|auth|oauth|mcp|setup|\.well-known|connect\/[^/?]{20,100})(?=[/?]|$)/;
/**
 * Whoever comes to the main address without a sign-in gets the front page ready to read, search engines
 * too, instead of the inside of the app that finds out who they are. The app itself signs in there.
 */
export function pageFor({ method, url = '/', headers }) {
  const [path, query = ''] = url.split('?');
  const stranger =
    (method === 'GET' || method === 'HEAD') &&
    path === '/' &&
    !/(^|&)(in|setup_action)(=|&|$)/.test(query) &&
    !/(^|;\s*)ycs_session=/.test(headers.cookie ?? '') &&
    !/Electron\//.test(headers['user-agent'] ?? '') &&
    // Not a page but a part of one.
    !headers.rsc;
  return stranger ? `/download${query && `?${query}`}` : url;
}
/** `edge`: the proxy in front says who asks, and is believed. */
export function frontOf({ api, pages, edge = false }) {
  const front = createServer((req, res) => {
    // Whoever asked is gone already.
    const from = req.socket.remoteAddress;
    if (!from) return res.destroy();
    const port = SERVER.test(req.url ?? '/') ? api : pages;
    const headers = { ...req.headers };
    if (!edge || !headers['x-forwarded-for']) headers['x-forwarded-for'] = from;
    let onward;
    try {
      onward = request(
        { host: '127.0.0.1', port, method: req.method, path: pageFor(req), headers },
        (back) => {
          // The main address is another page for each: nobody in between may keep it.
          if (/^\/(\?|$)/.test(req.url ?? '/')) {
            for (const [k, v] of Object.entries(back.headers))
              if (v !== undefined && k !== 'cache-control') res.setHeader(k, v);
            res.setHeader('Cache-Control', 'private, no-cache');
            res.writeHead(back.statusCode ?? 502);
          } else res.writeHead(back.statusCode ?? 502, back.rawHeaders);
          // At once: chats arrive in small pieces.
          res.flushHeaders();
          back.pipe(res);
          back.on('error', () => res.destroy());
        },
      );
    } catch {
      res.writeHead(400);
      return res.end();
    }
    onward.on('error', () => {
      if (res.headersSent) return res.destroy();
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '5' });
      res.end('Agentycs is starting. Try again in a few seconds.');
    });
    res.on('close', () => onward.destroy());
    req.pipe(onward);
  });
  // A chat's stream stays open for hours.
  front.requestTimeout = 0;
  return front;
}
