import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import type { FastifyReply, FastifyRequest } from 'fastify';

const compress = promisify(gzip);

function acceptsGzip(header = '') {
  let wildcard = false;
  for (const entry of header.split(',')) {
    const [encoding, ...parameters] = entry.toLowerCase().trim().split(/\s*;\s*/);
    const allowed = parameters.length === 0 || (parameters.length === 1
      && /^q=(?:1(?:\.0{0,3})?|0\.\d{1,3})$/.test(parameters[0]) && Number(parameters[0].slice(2)) > 0);
    if (encoding === 'gzip') return allowed;
    if (encoding === '*') wildcard = allowed;
  }
  return wildcard;
}

// Only apply to buffered workspace reads. Streams, exports and errors keep
// their own framing and credential-bearing responses never enter this hook.
export async function compressWorkspace(request: FastifyRequest, reply: FastifyReply, payload: unknown) {
  const path = request.routeOptions.url;
  if (request.method !== 'GET' || (path !== '/api/library' && path !== '/api/chats/:chatId/story')) return payload;
  if (reply.statusCode !== 200 || typeof payload !== 'string' || reply.hasHeader('Content-Encoding')) return payload;
  reply.header('Vary', 'Accept-Encoding');
  if (Buffer.byteLength(payload) < 1024 || !acceptsGzip(request.headers['accept-encoding'])) return payload;
  const compressed = await compress(payload);
  reply.header('Content-Encoding', 'gzip');
  return compressed;
}
