/** Stands in for the model, so that the real Codex can be driven: one list of items for each request. */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { zstdDecompressSync } from 'node:zlib';

export type Step =
  | { type: 'text' | 'thinking'; text: string }
  | { type: 'call'; name: string; namespace?: string; input: Record<string, unknown> }
  | { type: 'freeform'; name: string; input: string }
  | { type: 'raw'; item: Record<string, unknown> }
  | { type: 'fails'; code: string; message: string };
export const writes = (text: string): Step => ({ type: 'text', text });
export const reasons = (text: string): Step => ({ type: 'thinking', text });
export const calls = (name: string, input: Record<string, unknown>, namespace?: string): Step => ({
  type: 'call',
  name,
  input,
  ...(namespace ? { namespace } : {}),
});

/** A turn is what to answer, or a function of the request. Helpers are known by HELPER in their task. */
export async function scriptedResponsesApi(
  script: Array<Step[] | ((body: string) => Step[] | Promise<Step[]>)>,
) {
  const bodies: string[] = [];
  let n = 0;
  let ids = 0;
  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (d: Buffer) => parts.push(d));
    req.on('end', () => void answer(Buffer.concat(parts)));
    const answer = async (sent: Buffer) => {
      if (req.method !== 'POST' || !req.url!.endsWith('/responses')) {
        res.writeHead(404).end();
        return;
      }
      const body = (
        req.headers['content-encoding'] === 'zstd' ? zstdDecompressSync(sent) : sent
      ).toString();
      const { input } = JSON.parse(body) as { input: Array<{ role?: string; type?: string }> };
      let steps: Step[];
      if (
        JSON.stringify(
          input.filter((i) => i.role === 'user' || i.type === 'agent_message'),
        ).includes('HELPER')
      )
        steps = [writes('The helper is done.')];
      else {
        bodies.push(body);
        const turn = script[n++] ?? [writes('All done.')];
        steps = typeof turn === 'function' ? await turn(body) : turn;
      }
      const fails = steps.find((s) => s.type === 'fails');
      if (fails) {
        res.writeHead(429, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            error: { type: fails.code, message: fails.message, resets_at: 4_102_444_800 },
          }),
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (type: string, more: object) =>
        res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
      send('response.created', { response: { id: 'r' } });
      steps.forEach((s, output_index) => {
        const id = `i${++ids}`;
        const at = { item_id: id, output_index };
        const done = (item: object) => send('response.output_item.done', { output_index, item });
        const added = (item: object) => send('response.output_item.added', { output_index, item });
        const pieces = (text: string) => text.split(/(?<= )/);
        if (s.type === 'text') {
          const item = { type: 'message', role: 'assistant', id };
          added({ ...item, content: [] });
          for (const delta of pieces(s.text))
            send('response.output_text.delta', { ...at, content_index: 0, delta });
          done({ ...item, content: [{ type: 'output_text', text: s.text }] });
        } else if (s.type === 'thinking') {
          const item = { type: 'reasoning', id, encrypted_content: null };
          added({ ...item, summary: [] });
          send('response.reasoning_summary_part.added', { ...at, summary_index: 0 });
          for (const delta of pieces(s.text))
            send('response.reasoning_summary_text.delta', { ...at, summary_index: 0, delta });
          done({ ...item, summary: [{ type: 'summary_text', text: s.text }] });
        } else if (s.type === 'call')
          done({
            type: 'function_call',
            id,
            call_id: `c${id}`,
            name: s.name,
            ...(s.namespace ? { namespace: s.namespace } : {}),
            arguments: JSON.stringify(s.input),
          });
        else if (s.type === 'freeform')
          done({ type: 'custom_tool_call', id, call_id: `c${id}`, name: s.name, input: s.input });
        else if (s.type === 'raw') done({ id, ...s.item });
      });
      send('response.completed', {
        response: { id: 'r', usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
      });
      res.end();
    };
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  return {
    bodies,
    /** For the test's own `config.toml`. */
    config: `model = "gpt-5.2"\nmodel_provider = "stand-in"\n[model_providers.stand-in]\nname = "stand-in"\nbase_url = "${url}"\nwire_api = "responses"\nrequest_max_retries = 0\nstream_max_retries = 0\n`,
    close: () => new Promise<void>((r) => (server.close(() => r()), server.closeAllConnections())),
  };
}
