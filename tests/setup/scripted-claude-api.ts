/** Stands in for the model, so that the real Claude Code can be driven: one list of blocks for each turn. */
import { type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export type Block =
  | { type: 'text' | 'thinking'; text: string }
  | { type: 'tool_use'; name: string; input: Record<string, unknown> };
export const says = (text: string): Block => ({ type: 'text', text });
export const thinks = (text: string): Block => ({ type: 'thinking', text });
export const uses = (name: string, input: Record<string, unknown>): Block => ({
  type: 'tool_use',
  name,
  input,
});

/** A turn is what to answer, or a function of the request, which may refuse it with a status. Helpers are known by HELPER in their task. */
export async function scriptedClaudeApi(
  script: Array<Block[] | ((body: string) => number | Block[] | Promise<Block[]>)>,
) {
  const bodies: string[] = [];
  let n = 0;
  let ids = 0;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d: Buffer) => (body += d.toString()));
    req.on('end', () => void answer(req.url!, body, res));
  });
  const answer = async (url: string, body: string, res: ServerResponse) => {
    if (!url.includes('/messages') || url.includes('count_tokens')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{"type":"error","error":{"type":"not_found_error","message":"none"}}');
      return;
    }
    const j = JSON.parse(body) as { model: string; tools?: unknown[]; messages: unknown[] };
    let blocks: Block[];
    if (!j.tools?.length) blocks = [says('title')];
    else if (JSON.stringify(j.messages[0]).includes('HELPER'))
      blocks = [says('The helper is done.')];
    else {
      bodies.push(body);
      const turn = script[n++] ?? [says('All done.')];
      const now = typeof turn === 'function' ? await turn(body) : turn;
      if (typeof now === 'number') {
        res.writeHead(now, { 'content-type': 'application/json' });
        res.end('{"type":"error","error":{"type":"invalid_request_error","message":"Not now"}}');
        return;
      }
      blocks = now;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (type: string, data: object) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send('message_start', {
      message: {
        id: `msg_${++ids}`,
        type: 'message',
        role: 'assistant',
        model: j.model,
        content: [],
        stop_reason: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    });
    blocks.forEach((b, index) => {
      const delta = (d: object) => send('content_block_delta', { index, delta: d });
      if (b.type === 'tool_use') {
        const content_block = { type: 'tool_use', id: `toolu_${++ids}`, name: b.name, input: {} };
        send('content_block_start', { index, content_block });
        delta({ type: 'input_json_delta', partial_json: JSON.stringify(b.input) });
      } else if (b.type === 'thinking') {
        send('content_block_start', {
          index,
          content_block: { type: 'thinking', thinking: '', signature: '' },
        });
        delta({ type: 'thinking_delta', thinking: b.text });
        delta({ type: 'signature_delta', signature: 'abc' });
      } else {
        send('content_block_start', { index, content_block: { type: 'text', text: '' } });
        for (const text of b.text.split(/(?<= )/)) delta({ type: 'text_delta', text });
      }
      send('content_block_stop', { index });
    });
    const stop_reason = blocks.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn';
    send('message_delta', {
      delta: { stop_reason, stop_sequence: null },
      usage: { output_tokens: 1 },
    });
    send('message_stop', {});
    res.end();
  };
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    bodies,
    close: () => new Promise<void>((r) => (server.close(() => r()), server.closeAllConnections())),
  };
}
