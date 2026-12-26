import { z } from 'zod';
import { AppError } from '../core/errors.js';
import type { Store } from '../persistence/store.js';
import type { Change } from '../shared/changes.js';
import { generationIdentitySchema } from '../shared/contracts.js';
import { message } from '../shared/localization.js';
import type { GenerationCoordinator } from './coordinator.js';

export const waitSchema = z.strictObject({
  operationId: generationIdentitySchema.describe('generationId or jobId returned when work was accepted'),
  kind: z.enum(['generation', 'job', 'guidance']).optional(),
  timeoutSeconds: z.number().min(0).max(60).default(30),
});

export function savedOperation(store: Store, operationId: string, kind?: z.infer<typeof waitSchema>['kind']) {
  const row = store.sqlite.prepare<[string, string, string], { kind: string; chatId: string; status: string; revision: number }>(`
    SELECT op.*, c.revision FROM (
      SELECT 'generation' AS kind, chat_id AS chatId, status FROM generations WHERE id=?
      UNION ALL SELECT 'job', chat_id, json_extract(data, '$.status') FROM context_jobs WHERE id=?
      UNION ALL SELECT 'guidance', chat_id, status FROM guidance_operations WHERE id=?
    ) op JOIN chats c ON c.id=op.chatId`).all(operationId, operationId, operationId).find(item => !kind || item.kind === kind);
  if (!row) throw new AppError(404, 'operation_not_found', message('errors.saved_response_request_not_found'));
  return row;
}

function operation(store: Store, coordinator: GenerationCoordinator, { operationId, kind }: z.infer<typeof waitSchema>) {
  const row = savedOperation(store, operationId, kind);
  const jobId = row.kind === 'job' ? operationId : row.kind === 'generation' && row.status === 'running'
    ? store.sqlite.prepare<[string, string], { id: string }>(`SELECT id FROM context_jobs WHERE chat_id=?
        AND json_extract(data,'$.status')='running' AND json_extract(data,'$.generationId')=? ORDER BY rowid DESC LIMIT 1`)
      .get(row.chatId, operationId)?.id : undefined;
  const review = jobId && coordinator.context.liveProgress(jobId).deletionReviewToken;
  const needsInput = review ? 'job_deletion' : row.status === 'awaiting_review' ? 'repair_action' : undefined;
  return { operationId, ...row, jobId, needsInput };
}

// This observes a saved operation. Abort, timeout and disconnect only release
// the observer. They must never signal cancellation to the provider.
export async function waitForOperation(store: Store, coordinator: GenerationCoordinator, input: unknown, signal: AbortSignal) {
  const query = waitSchema.parse(input);
  const initial = operation(store, coordinator, query);
  if (initial.status !== 'running' || initial.needsInput) return { ...initial, timedOut: false };
  if (!query.timeoutSeconds) return { ...initial, timedOut: true };
  return new Promise<typeof initial & { timedOut: boolean }>((resolve, reject) => {
    function cleanup() {
      clearTimeout(timer);
      coordinator.events.off('changed', changed);
      signal.removeEventListener('abort', aborted);
    }
    function aborted() { cleanup(); reject(signal.reason); }
    function check(timeout: boolean) {
      try {
        const current = operation(store, coordinator, query);
        const running = current.status === 'running' && !current.needsInput;
        if (running && !timeout) return;
        cleanup();
        resolve({ ...current, timedOut: running });
      } catch (error) { cleanup(); reject(error); }
    }
    function changed(change: Change) {
      if (change.kind === 'all' || change.kind === 'library'
        || (change.kind === 'chat' && change.chatId === initial.chatId && change.detail === 'state')) check(false);
    }
    const timer = setTimeout(() => check(true), query.timeoutSeconds * 1000);
    coordinator.events.on('changed', changed);
    signal.addEventListener('abort', aborted, { once: true });
  });
}
