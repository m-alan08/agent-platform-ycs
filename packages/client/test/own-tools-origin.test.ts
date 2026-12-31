/** The tools of a chat with a person's own setup answer on this computer, where browsers are too. */
import { afterEach, expect, it } from 'vitest';
import { OwnTools } from '../src/runtime/own/tools';

let tools: OwnTools | undefined;
afterEach(() => tools?.close());

it('answers the program that has the key, and no page in a browser even with the key', async () => {
  tools = new OwnTools();
  const { url, key } = await tools.begin('chat_1', {} as Parameters<OwnTools['begin']>[1]);
  const call = (headers: Record<string, string>) =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
  const mine = await call({ authorization: `Bearer ${key}` });
  expect(mine.status).toBe(200);
  expect(await mine.json()).toMatchObject({ id: 1, result: {} });
  // A page always names itself, and a program never does.
  for (const origin of ['https://evil.example', 'http://127.0.0.1:4317', 'null'])
    expect((await call({ authorization: `Bearer ${key}`, origin })).status, origin).toBe(401);
  expect((await call({})).status).toBe(401);
});
