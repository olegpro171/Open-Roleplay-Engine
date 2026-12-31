import { useLayoutEffect, useRef, useState } from 'react';
import type { ExtractionReview } from '../../../../shared/lorebook';
import { message as msg } from '../../../localization/localization';
import { api, ApiError } from '../../../platform/api';
import { newId } from '../../../platform/uuid';
import { useConfirmation } from '../../../ui/dialogs/Confirmation';
import { LoreDiagnostics } from '../../../workspace/context/LoreDiagnostics';
import type { RunCommand } from '../../../workspace/sync/useWorkspaceCommands';
import { BookImportDetails } from '../BookImportDetails';

type Extraction = { requestId: string; revision: number };

export function useBookExtraction(id: string | undefined, revision: number | null, run: RunCommand, extracted: (bookId: string) => void) {
  const [pending, setPending] = useState<Extraction | null>(null);
  const current = useRef<string | undefined>(undefined);
  // An external edit invalidates the review, but an already submitted
  // command must remain available for receipt reconciliation.
  const confirm = useConfirmation(revision === null ? null : `${id}:${revision}`);
  useLayoutEffect(() => {
    current.current = id;
    return () => { current.current = undefined; };
  }, [id]);
  const path = '/library/characters/' + encodeURIComponent(id ?? '') + '/extract';

  async function commit(command: Extraction) {
    if (!id || current.current !== id) return;
    // The write can advance the library revision before the response reaches
    // the editor. Suppress the generic stale-draft dialog until reconciled.
    setPending(command);
    let saved: string | undefined;
    let rejected = false;
    const ok = await run(async () => {
      try {
        const result = await api<{ bookId: string }>(path, 'POST', command);
        saved = result.bookId;
      } catch (error) {
        rejected = error instanceof ApiError && error.status >= 400 && error.status < 500;
        // A revision conflict already has a dedicated editor warning after refresh.
        if (error instanceof ApiError && error.code === 'revision_conflict') return;
        throw error;
      }
    });
    if (current.current !== id) return;
    if (ok && saved) extracted(saved);
    else if (rejected) setPending(null);
  }

  async function review() {
    if (!id || revision === null || current.current !== id || pending) return;
    let plan: ExtractionReview | undefined;
    const ok = await run(async () => { plan = await api<ExtractionReview>(path); });
    // A changed revision is handled by the same editor reconciliation as an
    // unrelated remote edit. Never accept a new revision on the user's behalf.
    if (!ok || !plan || current.current !== id || plan.revision !== revision) return;
    const command = { revision, requestId: newId() };
    if (plan.book && plan.diagnostics.length) {
      confirm({
        tone: 'warning', title: msg('character_editor.extract_embedded_lorebook'),
        message: msg('character_editor.reviewExtraction'),
        details: <><BookImportDetails book={plan.book} /><LoreDiagnostics importing diagnostics={plan.diagnostics} /></>,
        actionLabel: msg('character_editor.extract_embedded_lorebook'), onConfirm: () => void commit(command),
      });
    } else await commit(command);
  }

  return { review, retry: pending ? () => void commit(pending) : null };
}
