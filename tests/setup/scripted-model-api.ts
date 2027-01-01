/**
 * Stands in for the models of Grok (chat completions) and Gemini (generateContent), so that the real
 * programs can be driven. `use(tool, input)` in a message makes it use that tool, once.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export const use = (tool: string, input: object) => `DO:${JSON.stringify([tool, input])}:OD`;

type Json = Record<string, unknown>;
const textOf = (v: unknown): string =>
  typeof v === 'string'
    ? v
    : Array.isArray(v)
      ? v.map((p: Json) => (typeof p.text === 'string' ? p.text : '')).join(' ')
      : '';

export async function scriptedModelApi() {
  const bodies: string[] = [];
  /** Refused with 429, one request each. */
  const refuses: object[] = [];
  let ids = 0;
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d: Buffer) => (raw += d.toString()));
    req.on('end', () => {
      if (req.method !== 'POST') {
        res.writeHead(404);
        return res.end('{}');
      }
      bodies.push(raw);
      const no = refuses.shift();
      if (no) {
        res.writeHead(429, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(no));
      }
      const body = JSON.parse(raw) as Json;
      const google = Array.isArray(body.contents);
      const messages = (google ? body.contents : (body.messages ?? [])) as Json[];
      let last = '';
      for (const m of messages) {
        const answered =
          m.role === 'tool' ||
          (google && (m.parts as Json[]).some((p) => p.functionResponse !== undefined));
        const said = textOf(google ? m.parts : m.content);
        if (answered) last = '';
        else if (m.role === 'user' && said.includes('DO:')) last = said;
      }
      const todo = /DO:(.*?):OD/s.exec(last)?.[1];
      const tool = todo && body.tools ? (JSON.parse(todo) as [string, object]) : undefined;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (o: object | string) =>
        res.write(`data: ${typeof o === 'string' ? o : JSON.stringify(o)}\r\n\r\n`);
      if (google) {
        const parts = tool
          ? [{ functionCall: { name: tool[0], args: tool[1] } }]
          : [{ text: 'I think.', thought: true }, { text: 'Hello ' }, { text: 'there.' }];
        parts.forEach((p, i) =>
          send({
            candidates: [
              {
                content: { role: 'model', parts: [p] },
                ...(i === parts.length - 1 ? { finishReason: 'STOP' } : {}),
              },
            ],
            usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
          }),
        );
      } else {
        const chunk = (delta: object, finish_reason: string | null) =>
          send({
            ...{ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'grok-4.6' },
            choices: [{ index: 0, delta, finish_reason }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          });
        const call = tool && {
          ...{ index: 0, id: `call_${++ids}`, type: 'function' },
          function: { name: tool[0], arguments: JSON.stringify(tool[1]) },
        };
        chunk(
          { role: 'assistant', ...(call ? { tool_calls: [call] } : { content: 'Hello there.' }) },
          null,
        );
        chunk({}, call ? 'tool_calls' : 'stop');
        send('[DONE]');
      }
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    bodies,
    refuses,
    close: () => {
      server.closeAllConnections();
      return new Promise((r) => server.close(r));
    },
  };
}
