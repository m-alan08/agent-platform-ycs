import { createInterface } from 'node:readline';
import { clientTransport, toolDefinitions, YcsTools } from './service';

const tools = new YcsTools(clientTransport());
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of lines) {
  let id: unknown;
  try {
    const message = JSON.parse(line) as {
      jsonrpc?: string;
      id?: unknown;
      method?: string;
      params?: { name?: string; arguments?: unknown };
    };
    id = message.id;
    if (id === undefined) continue;
    let result: unknown;
    if (message.method === 'initialize') {
      result = {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'ycs', version: '0.1.0' },
      };
    } else if (message.method === 'ping') {
      result = {};
    } else if (message.method === 'tools/list') {
      result = { tools: toolDefinitions };
    } else if (message.method === 'tools/call' && message.params?.name) {
      try {
        const data = await tools.call(message.params.name, message.params.arguments ?? {});
        result = { content: [{ type: 'text', text: JSON.stringify(data) }] };
      } catch (error) {
        result = {
          isError: true,
          content: [{ type: 'text', text: error instanceof Error ? error.message : 'Tool failed' }],
        };
      }
    } else {
      process.stdout.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: 'Method not found' },
        }) + '\n',
      );
      continue;
    }
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
  } catch (error) {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: id ?? null,
        error: {
          code: -32700,
          message: error instanceof Error ? error.message : 'Invalid JSON',
        },
      }) + '\n',
    );
  }
}
