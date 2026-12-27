import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { AppError } from '../core/errors.js';
import type { SummaryNode } from '../shared/context.js';
import { message } from '../shared/localization.js';
import { datasetEpoch } from './backup-store.js';

// A review is a snapshot of the exact action and its effects. Recompute
// inside the mutation transaction so equal revisions on siblings cannot match.
export function deletionReview<T extends object>(db: Database.Database, action: string, details: T) {
  const token = createHash('sha256').update(JSON.stringify(['deletion-v1', datasetEpoch(db), action, details])).digest('hex');
  return { ...details, token };
}

export function checkDeletionReview(review: { token: string }, supplied: string) {
  if (supplied !== review.token) throw new AppError(409, 'deletion_review_changed', message('errors.deletion_review_changed'));
}

type Drafts = Pick<ReturnType<typeof branchDeletionEffects>, 'draft' | 'regenerationDraft'>;
type StoryReview = { token: string } & (Drafts | { branches: Drafts[] });

function affectedDrafts(review: StoryReview) {
  return 'branches' in review ? review.branches : [review];
}

export function storyDeletionImpact(review: StoryReview) {
  const hasDrafts = affectedDrafts(review).some(({ draft, regenerationDraft }) => draft.hasText || regenerationDraft.hasText);
  return { token: review.token, hasDrafts };
}

export function checkStoryDeletionReview(review: StoryReview, token: string | undefined) {
  if (token !== undefined) return checkDeletionReview(review, token);
  // Older browser tabs only reviewed story revisions. Even an empty draft
  // can have changed since then. Only untouched drafts are safe to infer.
  if (affectedDrafts(review).some(({ draft, regenerationDraft }) =>
    draft.revision !== 0 || regenerationDraft.revision !== 0 || draft.hasText || regenerationDraft.hasText)) {
    throw new AppError(409, 'deletion_review_changed', message('errors.deletion_review_reload'));
  }
}

export function deletedVersions(nodes: Pick<SummaryNode, 'id' | 'revision' | 'manual' | 'approved' | 'level'>[]) {
  return {
    versionCount: nodes.length,
    candidateCount: nodes.filter(node => !node.approved).length,
    manualCorrections: nodes.filter(node => node.manual).map(({ id, revision, level }) => ({ id, revision, level })),
    versions: nodes.map(({ id, revision, level, approved }) => ({ id, revision, level, approved })),
  };
}

export function preparationHistory(db: Database.Database, chatId: string) {
  // Count the partial request index without parsing every retained body.
  return db.prepare<{ chatId: string }, { jobs: number; steps: number; requests: number }>(`
    SELECT (SELECT count(*) FROM context_jobs WHERE chat_id=@chatId) AS jobs,
      (SELECT count(*) FROM context_jobs j CROSS JOIN context_steps s ON s.job_id=j.id
        WHERE j.chat_id=@chatId) AS steps,
      (SELECT count(*) FROM context_jobs j CROSS JOIN context_steps s INDEXED BY context_step_request_history ON s.job_id=j.id
        WHERE j.chat_id=@chatId AND json_type(s.data,'$.request')='object') AS requests
  `).get({ chatId });
}

// Branch and whole-chat deletion cover the same unsent work. Neither draft
// changes the story revision, so both independent revisions belong in the review.
export function branchDeletionEffects(db: Database.Database, chatId: string) {
  const row = db.prepare<{ chatId: string }, {
    turnCount: number; latestTurnId: string | null; variantCount: number; pinCount: number;
    generationCount: number; generationRequestCount: number; guidanceVersionCount: number; guidanceRequestCount: number;
    draftRevision: number; draftPresent: number; regenerationRevision: number; regenerationPresent: number;
  }>(`
    SELECT (SELECT count(*) FROM turns WHERE chat_id=@chatId) AS turnCount,
      (SELECT id FROM turns WHERE chat_id=@chatId ORDER BY position DESC LIMIT 1) AS latestTurnId,
      (SELECT count(*) FROM turns t CROSS JOIN response_variants v ON v.turn_id=t.id WHERE t.chat_id=@chatId) AS variantCount,
      (SELECT count(*) FROM turns WHERE chat_id=@chatId AND pinned=1) AS pinCount,
      (SELECT count(*) FROM generations WHERE chat_id=@chatId) AS generationCount,
      (SELECT count(*) FROM generations WHERE chat_id=@chatId AND request IS NOT NULL) AS generationRequestCount,
      (SELECT count(*) FROM guidance_versions WHERE chat_id=@chatId) AS guidanceVersionCount,
      (SELECT count(*) FROM guidance_operations WHERE chat_id=@chatId AND request IS NOT NULL) AS guidanceRequestCount,
      coalesce(d.revision,0) AS draftRevision, coalesce(d.text,'') <> '' AS draftPresent,
      coalesce(r.revision,0) AS regenerationRevision, coalesce(r.text,'') <> '' AS regenerationPresent
    FROM chats c LEFT JOIN composer_drafts d ON d.chat_id=c.id LEFT JOIN regeneration_drafts r ON r.chat_id=c.id
    WHERE c.id=@chatId
  `).get({ chatId });
  if (!row) throw new AppError(404, 'chat_not_found', message('errors.chat_not_found'));
  const { draftRevision, draftPresent, regenerationRevision, regenerationPresent, ...history } = row;
  return {
    ...history, draft: { revision: draftRevision, hasText: Boolean(draftPresent) },
    regenerationDraft: { revision: regenerationRevision, hasText: Boolean(regenerationPresent) },
    preparation: preparationHistory(db, chatId),
  };
}

// Keep a whole-chat result proportional to the branch count, independent
// of the number of saved summary versions across all the branches.
export function branchMemoryCounts(db: Database.Database, chatId: string) {
  return db.prepare<[string], {
    summaryCount: number; versionCount: number; candidateCount: number; manualCorrectionCount: number; forkSourceRequestCount: number;
  }>(`
    SELECT count(DISTINCT id) AS summaryCount, count(*) AS versionCount,
      count(*) FILTER (WHERE json_extract(data,'$.approved')=0) AS candidateCount,
      count(*) FILTER (WHERE json_extract(data,'$.manual')=1) AS manualCorrectionCount,
      count(*) FILTER (WHERE fork_source_request IS NOT NULL) AS forkSourceRequestCount
    FROM summaries WHERE chat_id=?
  `).get(chatId);
}
