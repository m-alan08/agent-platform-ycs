/** Server and pages at one address: what belongs to the server goes there, the rest to the pages. */
import { createServer, request } from 'node:http';

const SERVER = /^\/(v1|auth|oauth|mcp|setup|\.well-known|connect\/[^/?]{20,100})(?=[/?]|$)/;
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
        { host: '127.0.0.1', port, method: req.method, path: req.url, headers },
        (back) => {
          res.writeHead(back.statusCode ?? 502, back.rawHeaders);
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
