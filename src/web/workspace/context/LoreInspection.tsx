import { useState } from 'react';
import { atAuthorNote, type LoreOutcome, type LoreResolution } from '../../../shared/lorebook';
import { locale, t, useLocale } from '../../localization/localization';
import { loreReasonLabel, placementLabel, stateLabel } from '../../localization/localization-labels';
import { DisclosureSummary } from '../../ui/DisclosureSummary';
import { LoreDiagnostics } from './LoreDiagnostics';
import { LorePagination, lorePageSize } from './LorePagination';

export function LoreTokenTotal({ tokens }: { tokens: number }) {
  useLocale();
  return <span className="lore-estimate">{t('prompt_peek.lore_token_estimate', { tokens: tokens.toLocaleString(locale()) })}</span>;
}

function OutcomeRow({ outcome }: { outcome: LoreOutcome }) {
  const { destination } = outcome;
  const tokens = outcome.tokens.toLocaleString(locale());
  return <details className="lore-outcome">
    <DisclosureSummary>
      <span>{outcome.name || t('lorebook_editor.unnamed_entry')}</span>
      {outcome.status === 'admitted' && <span className="lore-estimate">
        <span aria-hidden="true">{tokens}</span>
        <span className="sr-only">{t('prompt_peek.lore_token_estimate', { tokens })}</span>
      </span>}
    </DisclosureSummary>
    <div className="lore-outcome-body">
      <p className="small">{loreReasonLabel(outcome.reason)}</p>
      {destination && <p className="small">{placementLabel(destination.placement)}, {stateLabel(destination.role)}{(destination.placement === 'history' || atAuthorNote(destination.placement)) && t('prompt_peek.depth', { depth: destination.depth })}</p>}
      {outcome.text ? <div className="prose">{outcome.text}</div> : <p className="small muted">{t('prompt_peek.no_resolved_prose')}</p>}
    </div>
  </details>;
}

function OutcomeGroup({ outcomes, status }: { outcomes: LoreOutcome[]; status: LoreOutcome['status'] }) {
  const [page, setPage] = useState(0);
  const admitted = status === 'admitted';
  const label = t(admitted ? 'prompt_peek.admitted_group' : 'prompt_peek.excluded_group', { total: outcomes.length.toLocaleString(locale()) });
  const last = Math.ceil(outcomes.length / lorePageSize) - 1;
  return <details className="lore-outcome-group" open={admitted} aria-label={label}>
    <DisclosureSummary>
      <span>{label}</span>
      {admitted && <span className="lore-estimate">{t('prompt_peek.lore_token_column')}</span>}
    </DisclosureSummary>
    <div className="lore-outcome-list">
      {outcomes.slice(page * lorePageSize, (page + 1) * lorePageSize).map(outcome => <OutcomeRow key={outcome.id} outcome={outcome} />)}
      {last > 0 && <LorePagination page={page} last={last} change={setPage} />}
    </div>
  </details>;
}

export function LoreInspection({ lore, historical = false }: { lore: LoreResolution | null | undefined; historical?: boolean }) {
  useLocale();
  if (lore === null) return <p className="small muted">{t('prompt_peek.no_lorebook_was_selected_for_this_request')}</p>;
  if (!lore) return <p className="small muted">{historical ? t('prompt_peek.lore_metadata_is_unavailable_for_this_saved') : t('prompt_peek.no_lorebook_resolution_is_attached_to_this')}</p>;
  const groups: Record<LoreOutcome['status'], LoreOutcome[]> = { admitted: [], excluded: [] };
  for (const outcome of lore.outcomes) groups[outcome.status].push(outcome);
  return <section className="lore-inspection" aria-label={t('prompt_peek.resolved_lore')}>
    <h3>{lore.book.name}</h3>
    {lore.detailsAvailable ? <p className="small" role="status">{t('prompt_peek.loading_saved_lore_details')}</p> : <>
      <p className="small muted">{t('prompt_peek.lore_evaluation', { admitted: groups.admitted.length.toLocaleString(locale()), evaluated: lore.outcomes.length.toLocaleString(locale()) })}{lore.pressure && t('interface.pressure_exclusions_applied')}</p>
      <LoreDiagnostics diagnostics={lore.diagnostics} />
      {lore.outcomes.length === 0 && <p className="small muted">{t('prompt_peek.this_book_has_no_entries_to_evaluate')}</p>}
      {(['admitted', 'excluded'] as const).map(status => {
        const outcomes = groups[status];
        if (!outcomes.length) return null;
        // A new resolution starts on the first page even when the book stays selected.
        const key = JSON.stringify([lore.book.id, lore.book.revision, lore.epoch, status, outcomes.map(outcome => outcome.id)]);
        return <OutcomeGroup key={key} outcomes={outcomes} status={status} />;
      })}
      <p className="lore-source small muted">{historical ? t('prompt_peek.this_saved_resolution_retains_the_original_entry') : t('prompt_peek.resolved_against_original_recent_messages_including_unsent')}</p>
    </>}
  </section>;
}
