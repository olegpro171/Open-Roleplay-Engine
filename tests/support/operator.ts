import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import type { OperatorStatus } from '../../src/shared/operator.js';

const response = z.union([
  z.object({ id: z.number(), result: z.unknown() }),
  z.object({ id: z.number(), error: z.object({ code: z.number(), message: z.string() }) }),
]);
const result = z.object({ isError: z.boolean().optional(), content: z.array(z.object({ type: z.literal('text'), text: z.string() })).min(1) });

// Exercise the same executable, pipes and MCP negotiation as a desktop client.
export async function connectOperator(setup: NonNullable<OperatorStatus['setup']>) {
  const child = spawn(setup.command, setup.args, { stdio: 'pipe' });
  const lines = createInterface({ input: child.stdout });
  let sequence = 0;
  let toolUpdates = 0;
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const stopped = new Promise<void>(resolve => {
    child.once('close', () => {
      for (const { reject } of pending.values()) reject(new Error('ORE bridge closed'));
      pending.clear();
      resolve();
    });
  });
  child.on('error', () => child.kill());
  child.stdin.on('error', () => child.kill());
  lines.on('line', line => {
    const value: unknown = JSON.parse(line);
    if (value && typeof value === 'object' && 'method' in value && value.method === 'notifications/tools/list_changed') {
      toolUpdates++;
      return;
    }
    const packet = response.safeParse(value);
    if (!packet.success) return;
    const { id } = packet.data;
    const request = pending.get(id);
    pending.delete(id);
    if ('error' in packet.data) request?.reject(new Error(JSON.stringify(packet.data.error)));
    else request?.resolve(packet.data.result);
  });
  function write(method: string, params: object, id?: number) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  }
  function rpc(method: string, params: object) {
    return new Promise<unknown>((resolve, reject) => {
      if (child.stdin.destroyed) return reject(new Error('ORE bridge closed'));
      const id = ++sequence;
      pending.set(id, { resolve, reject });
      write(method, params, id);
    });
  }
  let initialization: unknown;
  try {
    initialization = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'ore-test', version: '1' } });
    write('notifications/initialized', {});
  } catch (error) { child.kill(); throw error; }
  return {
    rpc, initialization, get toolUpdates() { return toolUpdates; },
    async call(name: string, args: Record<string, unknown>) {
      const { content, isError } = result.parse(await rpc('tools/call', { name, arguments: args }));
      const text = content[0].text;
      let value: unknown;
      try { value = JSON.parse(text); } catch { value = text; }
      return { isError, value };
    },
    async close() { child.stdin.end(); await stopped; },
  };
}

/** Assemble a single result, without ever repeating the original command. */
export async function completeResult(client: Awaited<ReturnType<typeof connectOperator>>, value: unknown): Promise<unknown> {
  const page = z.object({ cursor: z.uuid(), chunk: z.string(), offset: z.number(), nextOffset: z.number().nullable() });
  const first = page.safeParse(value);
  if (!first.success) return value;
  let { chunk, nextOffset, cursor } = first.data;
  while (nextOffset !== null) {
    const result = await client.call('ore_read_more', { cursor, offset: nextOffset });
    const next = page.parse(result.value);
    if (next.offset !== chunk.length || next.cursor !== cursor || !next.chunk) throw new Error('Invalid continuation page');
    chunk += next.chunk;
    nextOffset = next.nextOffset;
  }
  return JSON.parse(chunk);
}
