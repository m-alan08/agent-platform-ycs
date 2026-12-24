/**
 * Stands in for the provider, so that the real Claude Code can be tried without an account: it calls
 * the given tools one after the other, notes what came back, and then answers.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface ToolCall {
  name: string;
  input: Record<string, unknown>;
}
interface Block {
  type: string;
  content?: unknown;
  is_error?: boolean;
}

/** `goesOn`: more messages follow, and what was called for the ones before does not count. */
export async function fakeClaudeApi(calls: ToolCall[], goesOn = false) {
  const seen = { tools: [] as string[], results: [] as Array<{ text: string; error: boolean }> };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d: Buffer) => (body += d.toString()));
    req.on('end', () => {
      if (!req.url!.includes('/messages') || req.url!.includes('count_tokens')) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end('{"type":"error","error":{"type":"not_found_error","message":"none"}}');
        return;
      }
      const j = JSON.parse(body) as {
        model: string;
        tools?: Array<{ name: string }>;
        messages: Array<{ content: string | Block[] }>;
      };
      const tools = (j.tools ?? []).map((t) => t.name);
      const answers = tools.includes('StructuredOutput');
      const results = j.messages
        .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
        .filter((c) => c.type === 'tool_result');
      if (answers) {
        seen.tools = tools;
        seen.results = results.map((r) => ({
          text: Array.isArray(r.content)
            ? (r.content as Array<{ text?: string; type: string }>)
                .map((c) => c.text ?? c.type)
                .join('')
            : String(r.content),
          error: !!r.is_error,
        }));
      }
      // Answered: the next request of the same message only ends it.
      const n = goesOn ? 0 : results.length;
      const reply = { acknowledged: true, outcome: 'completed', summary: 'Done', reply: 'ok' };
      const call = answers ? (calls[n] ?? { name: 'StructuredOutput', input: reply }) : null;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (type: string, data: object) =>
        res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      send('message_start', {
        message: {
          id: `msg_${Date.now()}_${n}`,
          type: 'message',
          role: 'assistant',
          model: j.model,
          content: [],
          stop_reason: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      });
      const block = call
        ? { type: 'tool_use', id: `toolu_${Date.now()}_${n}`, name: call.name, input: {} }
        : { type: 'text', text: '' };
      const delta = call
        ? { type: 'input_json_delta', partial_json: JSON.stringify(call.input) }
        : { type: 'text_delta', text: 'done' };
      send('content_block_start', { index: 0, content_block: block });
      send('content_block_delta', { index: 0, delta });
      send('content_block_stop', { index: 0 });
      send('message_delta', {
        delta: { stop_reason: call ? 'tool_use' : 'end_turn', stop_sequence: null },
        usage: { output_tokens: 1 },
      });
      send('message_stop', {});
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    seen,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
