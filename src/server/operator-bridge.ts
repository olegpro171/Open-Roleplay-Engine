// This module runs as a standalone .mjs file. Keep it valid JavaScript even
// before compilation so development installations work without a prior build.
import { readFileSync } from 'node:fs';
import { createConnection } from 'node:net';

function endpoint() {
  try {
    const { port, token } = JSON.parse(readFileSync(new URL('./endpoint.json', import.meta.url), 'utf8'));
    if (typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65535 &&
        typeof token === 'string' && token.length > 0 && !/[\r\n]/.test(token)) return { port, token };
  } catch { /* An absent endpoint means ORE is offline or the connector is disabled. */ }
  process.exit(1);
}

const { port, token } = endpoint();
const socket = createConnection({ host: '127.0.0.1', port });
process.exitCode = 1;
function fail() {
  process.exitCode = 1;
  socket.destroy();
}
socket.once('close', () => process.stdin.destroy());
socket.once('error', fail);
process.stdin.once('error', fail);
process.stdout.once('error', fail);
socket.setTimeout(5000, fail);
socket.once('connect', () => socket.write(token + '\n'));

// Keep MCP traffic back until ORE accepts the connection. A TCP read can
// split the acknowledgement or include the beginning of the first message.
const acknowledgement = Buffer.from('OK\n');
let matched = 0;
socket.on('data', function handshake(chunk) {
  if (!Buffer.isBuffer(chunk)) return fail();
  let offset = 0;
  while (offset < chunk.length && matched < acknowledgement.length) {
    if (chunk[offset++] !== acknowledgement[matched++]) return fail();
  }
  if (matched < acknowledgement.length) return;
  socket.off('data', handshake);
  socket.off('timeout', fail);
  socket.setTimeout(0);
  process.exitCode = 0;
  if (offset < chunk.length) process.stdout.write(chunk.subarray(offset));
  socket.pipe(process.stdout);
  process.stdin.once('end', () => socket.setTimeout(1000, () => socket.destroy()));
  process.stdin.pipe(socket);
});
