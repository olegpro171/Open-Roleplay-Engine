import { DialogActions } from '../../ui/dialogs/DialogActions';
import type { RunCommand } from '../../workspace/sync/useWorkspaceCommands';
import { ReadFailure } from '../../ui/InlineNotice';
import { type MessageText, errorText, t, useLocale } from '../../localization/localization';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { MemorySnapshot } from '../../../shared/contracts';
import type { PreparationDeletionPreview, SummaryNode } from '../../../shared/context';
import type { StoryPreparation } from '../../../shared/transcript';
import { summaryDeletion } from '../../../core/context-delete';
import { api } from '../../platform/api';
import type { summaryDeletionRows } from './MemoryLayerPlot';

export function useSummaryDeletion(snapshot: MemorySnapshot, preparation: StoryPreparation | undefined, setTab: (tab: 'current') => void) {
  const [deletionTarget, setDeletionTarget] = useState<{ node: SummaryNode; revision: number } | null>(null);
  const reviewToken = preparation?.deletionReviewToken;
  const reviewJobId = reviewToken ? preparation?.id : undefined;
  const [reviewRead, setReviewRead] = useState<{ token: string; preview?: PreparationDeletionPreview; error?: MessageText }>();
  const [reviewRetry, setReviewRetry] = useState(0);
  useEffect(() => {
    if (!reviewToken || !reviewJobId) return;
    setTab('current');
    setDeletionTarget(null);
    const controller = new AbortController();
    api<PreparationDeletionPreview>(`/context/jobs/${reviewJobId}/deletion`, 'GET', undefined, controller.signal)
      .then(preview => { if (!controller.signal.aborted && preview.token === reviewToken) setReviewRead({ token: reviewToken, preview }); })
      .catch(error => { if (!controller.signal.aborted) setReviewRead({ token: reviewToken, error: errorText(error) }); });
    return () => controller.abort();
  }, [reviewToken, reviewJobId, reviewRetry, setTab]);
  const review = reviewRead?.token === reviewToken ? reviewRead?.preview : undefined;
  const reviewError = reviewRead?.token === reviewToken ? reviewRead?.error : undefined;
  const reviewCurrent = review && review.revision === snapshot.revision;
  const preparationDeletion = useMemo(() => {
    if (!reviewCurrent || !review) return null;
    const deletedIds = new Set(review.deletedIds);
    return { deletedIds, deleted: snapshot.context.summaries.filter(node => deletedIds.has(node.id)), restoredTurnIds: review.restoredTurnIds };
  }, [reviewCurrent, review, snapshot.context.summaries]);
  const deletionHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (deletionTarget || reviewCurrent) deletionHeading.current?.focus(); }, [deletionTarget, reviewCurrent, reviewToken]);
  const manualDeletion = useMemo(() => deletionTarget && deletionTarget.revision === snapshot.revision
    ? summaryDeletion(snapshot.context, snapshot.turnSources.map(source => source.turnId), deletionTarget.node) : null, [deletionTarget, snapshot]);
  const deletion = reviewToken ? preparationDeletion : manualDeletion;
  const restoring = new Set(deletion?.restoredTurnIds ?? []);

  return {
    deletionTarget, setDeletionTarget, reviewToken, reviewJobId, review, reviewError, deletion, restoring, deletionHeading,
    retry: () => { setReviewRead(undefined); setReviewRetry(value => value + 1); },
    preparation, branchId: snapshot.id,
  };
}

export function SummaryDeletionReview({ model, rows, busy, locked, awaiting, run, deleted }: {
  model: ReturnType<typeof useSummaryDeletion>;
  rows: ReturnType<typeof summaryDeletionRows>;
  busy: boolean;
  locked: boolean;
  awaiting: boolean;
  run: RunCommand;
  deleted: () => void;
}) {
  useLocale();
  const {
    deletionTarget, setDeletionTarget, reviewToken, reviewJobId, review, reviewError, deletion, deletionHeading,
    retry, preparation, branchId,
  } = model;
  if (!deletionTarget && !reviewToken) return null;
  return <section className="summary-deletion" aria-label={t("memory.summary_deletion_preview")}>
    <h3 ref={deletionHeading} tabIndex={-1}>{t("memory.delete_summary_and_dependents")}</h3>
    {reviewToken && <p>{t('memory.preparation_deletion_description')}</p>}
    {deletion ? <>
      <p role="status">{t("memory.summaries_saved_versions_will_be_deleted_including", { size: deletion.deletedIds.size, length: deletion.deleted.length })}</p>
      {deletion.restoredTurnIds.length > 0 && <p>{t('memory_cleanup.restored', { count: deletion.restoredTurnIds.length })}</p>}
      {deletion.deleted.some(node => node.manual) && <p><strong>{t("memory.this_includes_manually_corrected_summaries")}</strong></p>}
      <p>{t("memory.all_versions_of_these_summaries_are_removed")}</p>
      {awaiting && <p role="status">{t("memory.close_the_repair_review_before_deleting_summaries")}</p>}
      <ul>{rows.map(({ node, label }) => <li key={node.id}>{label}
        {reviewToken && node.manual && <p>{node.text}</p>}</li>)}</ul>
    </> : reviewError ? <ReadFailure message={reviewError} retry={retry} />
      : <p role="status">{t(reviewToken ? 'memory.loading_preparation_deletion' : 'memory.the_chat_or_view_changed_cancel_this')}</p>}
    <DialogActions cancel={reviewJobId && preparation
      ? <button type="button" className="secondary" disabled={busy} onClick={() => void run(() => api(preparation.generationId ? `/generations/${preparation.generationId}/cancel` : `/context/jobs/${reviewJobId}/cancel`, 'POST', {}))}>{t('memory.decline_preparation_deletion')}</button>
        : <button type="button" className="secondary" disabled={busy} onClick={() => setDeletionTarget(null)}>{t("memory.cancel_deletion")}</button>}>
      {deletion && (reviewJobId && review
        ? <button type="button" className="danger" disabled={busy} onClick={() => void run(() => api(`/context/jobs/${reviewJobId}/deletion`, 'POST', { token: review.token }))}>{t('memory.delete_and_continue_preparation')}</button>
        : deletionTarget && <button type="button" className="danger" disabled={locked || awaiting} onClick={() => void run(async () => {
          await api(`/chats/${branchId}/context/summaries/${deletionTarget.node.id}`, 'DELETE', { revision: deletionTarget.revision, summaryRevision: deletionTarget.node.revision });
          setDeletionTarget(null); deleted();
        })}>{t("memory.delete_summaries", { size: deletion.deletedIds.size })}</button>)}
    </DialogActions>
  </section>;
}
