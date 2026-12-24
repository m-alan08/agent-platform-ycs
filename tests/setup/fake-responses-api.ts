/** The same as fake-claude-api.ts for the real Codex: runs the given commands, draws, answers. */
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

interface Item {
  type: string;
  output?: unknown;
}

export async function fakeResponsesApi(o: {
  commands?: string[];
  picture?: string;
  reply: string;
}) {
  const seen = { tools: [] as string[], results: [] as string[], input: '' };
  const commands = o.commands ?? [];
  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (d: Buffer) => parts.push(d));
    req.on('end', () => void answer());
    const answer = async () => {
      const sent = Buffer.concat(parts);
      if (req.url!.endsWith('/images/generations')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ created: 1, data: [{ b64_json: o.picture }] }));
        return;
      }
      if (req.method !== 'POST' || !req.url!.endsWith('/responses')) {
        res.writeHead(404).end();
        return;
      }
      const j = JSON.parse(
        (req.headers['content-encoding'] === 'zstd' ? zstdDecompressSync(sent) : sent).toString(),
      ) as {
        tools?: Array<{ name?: string; type: string }>;
        input: Item[];
      };
      seen.tools = (j.tools ?? []).map((t) => t.name ?? t.type);
      seen.input = JSON.stringify(j.input);
      seen.results = j.input
        .filter((i) => i.type === 'function_call_output')
        .map((i) => (typeof i.output === 'string' ? i.output : JSON.stringify(i.output)));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (type: string, more: object) =>
        res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
      const done = (output_index: number, item: object) =>
        send('response.output_item.done', { output_index, item });
      send('response.created', { response: { id: 'r' } });
      const n = seen.results.length;
      if (!n && o.picture && seen.tools.includes('image_gen')) {
        done(0, {
          type: 'function_call',
          id: 'f',
          call_id: 'c',
          namespace: 'image_gen',
          name: 'imagegen',
          arguments: '{"prompt":"a cat"}',
        });
      } else if (n < commands.length) {
        done(0, {
          type: 'function_call',
          id: `f${n}`,
          call_id: `c${n}`,
          name: 'exec_command',
          arguments: JSON.stringify({ cmd: commands[n] }),
        });
      } else {
        const item = { type: 'message', role: 'assistant', id: 'm' };
        send('response.output_item.added', { output_index: 1, item: { ...item, content: [] } });
        for (const delta of o.reply.match(/.{1,20}/gs)!) {
          send('response.output_text.delta', {
            item_id: 'm',
            output_index: 1,
            content_index: 0,
            delta,
          });
          await new Promise((r) => setTimeout(r, 20));
        }
        done(1, { ...item, content: [{ type: 'output_text', text: o.reply }] });
      }
      send('response.completed', {
        response: { id: 'r', usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
      });
      res.end();
    };
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const provider = o.picture
    ? // Its own provider, elsewhere: only that one makes pictures.
      [`openai_base_url="${url}"`, `chatgpt_base_url="${url}/"`]
    : [
        'model_provider="stand-in"',
        `model_providers.stand-in={name="stand-in",base_url="${url}",wire_api="responses"}`,
      ];
  return {
    seen,
    settings: ['model="gpt-5.2"', ...provider].flatMap((v) => ['-c', v]),
    close: () => new Promise((r) => server.close(r)),
  };
}

/** A sign-in that no real server accepts, in a folder of Codex's settings made for the test. */
export function signIn(codexHome: string) {
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const auth = { chatgpt_plan_type: 'pro', chatgpt_account_id: 'test', chatgpt_user_id: 'test' };
  const token = [
    { alg: 'none', typ: 'JWT' },
    { email: 'test@example.com', exp: 4_102_444_800, 'https://api.openai.com/auth': auth },
    { signature: 'none' },
  ]
    .map(part)
    .join('.');
  writeFileSync(
    join(codexHome, 'auth.json'),
    JSON.stringify({
      auth_mode: 'chatgpt',
      OPENAI_API_KEY: null,
      tokens: { id_token: token, access_token: token, refresh_token: 'none', account_id: 'test' },
      last_refresh: new Date().toISOString(),
    }),
  );
}
