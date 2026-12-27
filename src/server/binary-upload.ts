import { PassThrough, type Readable } from 'node:stream';
import { message } from '../shared/localization.js';
import { AppError } from '../core/errors.js';

export async function withUploadStream<T>(stream: Readable, shutdown: AbortSignal, interrupted: () => AppError,
  read: (input: Readable) => Promise<T>) {
  // Keep the HTTP stream alive long enough for an upload rejection to reach the client.
  const input = new PassThrough();
  const onError = () => { input.destroy(interrupted()); };
  const onClose = () => { if (!stream.readableEnded) onError(); };
  const onShutdown = () => { input.destroy(new AppError(503, 'server_stopping', message('errors.the_server_is_stopping'))); };
  const timer = setTimeout(() => input.destroy(interrupted()), 5 * 60_000);
  timer.unref();
  stream.once('error', onError);
  stream.once('close', onClose);
  shutdown.addEventListener('abort', onShutdown, { once: true });
  stream.pipe(input);
  if (shutdown.aborted) onShutdown();
  else if (stream.destroyed && !stream.readableEnded) onError();
  try {
    return await read(input);
  } finally {
    clearTimeout(timer);
    stream.unpipe(input);
    stream.off('error', onError);
    stream.off('close', onClose);
    shutdown.removeEventListener('abort', onShutdown);
    input.destroy();
  }
}
