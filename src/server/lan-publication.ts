import type { LanInterface } from '../shared/lan.js';

export type PublishLanHostname = (
  binding: LanInterface, port: number, bookmarkLabel: string, onChange: (hostname: string | null) => void,
) => { close(): Promise<void> };

// Load the multicast stack only when a Windows LAN listener actually needs it.
export const publishWindowsLanHostname: PublishLanHostname = (binding, port, bookmarkLabel, onChange) => {
  let closed = false;
  const starting = import('./lan-mdns.js').then(({ advertiseBookmark }) => {
    if (!closed) return advertiseBookmark(binding, port, bookmarkLabel, name => { if (!closed) onChange(name); });
  }).catch(() => { if (!closed) onChange(null); });
  return { async close() {
    closed = true;
    const publication = await starting;
    await publication?.close();
  } };
};
