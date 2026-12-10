import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { AppError } from '../core/errors.js';
import { downloadLifetimeMs, downloadLimit, preparedDownloadSchema } from '../shared/downloads.js';
import { message } from '../shared/localization.js';

type Source = { bytes: Buffer } | { path: string; cleanup: () => void };
type DownloadAccess = 'session' | 'desktop';
type Download = { access: DownloadAccess; owner: string; filename: string; source: Source; length: number; expires: number; readers: number };

export function attachmentDisposition(filename: string): string {
  if (/^[ -~]+$/.test(filename) && !filename.includes('%')) return `attachment; filename="${filename}"`;
  // RFC 6266 pairs a plain ASCII fallback with a UTF-8 extended parameter.
  const extension = /\.[a-z0-9]+$/i.exec(filename)?.[0] ?? '';
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="download${extension}"; filename*=UTF-8''${encoded}`;
}

// Retain only completed attachments. Backup and Connection attachments are encrypted.
export class Downloads {
  private readonly entries = new Map<string, Download>();
  private readonly timer: ReturnType<typeof setInterval>;
  private closed = false;

  constructor() {
    this.timer = setInterval(() => this.prune(), 30_000);
    this.timer.unref();
  }

  private remove(token: string, entry: Download) {
    if ('path' in entry.source) entry.source.cleanup();
    this.entries.delete(token);
  }
  private prune() {
    for (const [token, entry] of this.entries) {
      if (entry.expires <= Date.now() && entry.readers === 0) this.remove(token, entry);
    }
  }

  add(owner: string, filename: string, source: Source, access: DownloadAccess = 'session') {
    try {
      this.prune();
      if (this.closed) throw new AppError(503, 'server_stopping', message('errors.the_server_is_stopping_try_again_after_restart'));
      if (this.entries.size >= downloadLimit) throw new AppError(429, 'downloads_busy', message('errors.downloads_busy'));
      const token = randomBytes(32).toString('hex');
      const prepared = preparedDownloadSchema.parse({ url: `/api/downloads/${token}`, filename });
      const length = 'bytes' in source ? source.bytes.length : statSync(source.path).size;
      this.entries.set(token, { access, owner, filename, source, length, expires: Date.now() + downloadLifetimeMs, readers: 0 });
      return prepared;
    } catch (error) {
      if ('path' in source) source.cleanup();
      throw error;
    }
  }

  open(token: string, owner: string, desktop = false) {
    this.prune();
    const entry = this.entries.get(token);
    if (this.closed || !entry || entry.owner !== owner || (entry.access === 'desktop' && !desktop) || entry.expires <= Date.now()) {
      throw new AppError(404, 'download_expired', message('errors.download_expired'));
    }
    entry.readers++;
    let released = false;
    return { source: entry.source, length: entry.length, filename: entry.filename, release: (completed = false) => {
      if (released) return;
      released = true;
      entry.readers--;
      if (completed) entry.expires = 0;
      this.prune();
    } };
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    for (const entry of this.entries.values()) entry.expires = 0;
    this.prune();
  }
}
