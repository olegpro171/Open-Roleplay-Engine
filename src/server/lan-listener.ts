import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import type { Socket } from 'node:net';
import type { LanInterface } from '../shared/lan.js';

export type LanRoute = (request: IncomingMessage, response: ServerResponse) => void;
type LanIdentity = { key: string; cert: string };
export type LanTransport = { setIdentity: (identity: LanIdentity) => void; close: () => Promise<void> };
export type ListenLan = (binding: LanInterface, port: number, route: LanRoute, failed: () => void, identity: LanIdentity) => Promise<LanTransport>;

export const listenLan: ListenLan = (binding, port, route, failed, identity) => {
  const sockets = new Set<Socket>();
  const server = createServer({ ...identity, minVersion: 'TLSv1.2' }, route);
  server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  return new Promise((resolve, reject) => {
    const startingFailed = (error: Error) => { server.close(); reject(error); };
    server.once('error', startingFailed);
    server.listen({ host: binding.address, port, exclusive: true }, () => {
      server.removeListener('error', startingFailed);
      server.on('error', failed);
      resolve({
        setIdentity: identity => server.setSecureContext({ ...identity, minVersion: 'TLSv1.2' }),
        close: () => new Promise<void>(closed => {
          server.close(() => closed());
          for (const socket of sockets) socket.destroy();
        }),
      });
    });
  });
};
