import { preparedDownloadSchema } from '../../shared/downloads';
import { MessageError, message } from '../../shared/localization';

export function startDownload(value: unknown): void {
  const parsed = preparedDownloadSchema.safeParse(value);
  if (!parsed.success) throw new MessageError(message('errors.download_failed'));
  clickDownload(parsed.data.url, parsed.data.filename);
}

// Plain client-side exports never accept a URL. Server-prepared files go
// through startDownload and its protected path check instead.
export function downloadJsonText(text: string, filename: string, releaseAfterMs: number) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  try { clickDownload(url, filename); }
  finally { setTimeout(() => URL.revokeObjectURL(url), releaseAfterMs); }
}

function clickDownload(url: string, filename: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.hidden = true;
  document.body.appendChild(link);
  try { link.click(); }
  finally { link.remove(); }
}
