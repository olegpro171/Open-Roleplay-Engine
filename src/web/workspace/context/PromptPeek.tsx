import { requestMessages, requestParameters, type WireMessage } from '../../../shared/chatgpt';
import { InlineNotice } from '../../ui/InlineNotice';
import { CopyText, promptText } from '../../ui/CopyText';
import { FadingLabel } from '../../ui/controls/Controls';
import { DisclosureSummary } from '../../ui/DisclosureSummary';
import { CacheForecastPanel } from './CacheForecastPanel';
import { requestInputLimit, type InputLimitKind, type MemoryMode } from '../../../shared/memory-mode';
import { openModal } from '../../ui/dialogs/dialog-focus';
import { ModalDialog } from '../../ui/dialogs/ModalDialog';
import { formatMessage, message, type MessageText } from '../../localization/localization';
import { t, useLocale, locale } from '../../localization/localization';
import { loreReasonLabel, placementLabel, stateLabel } from '../../localization/localization-labels';
import { Icon } from '../../ui/Icon';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PromptEntry, RequestPreview, RequestEstimate } from '../../../shared/contracts';
import { requestEstimate } from '../../../shared/contracts';
import { LoreDiagnostics } from '../../features/library/lorebooks/LorebookEditor';
import { WarningMessages } from '../../ui/dialogs/WarningDialog';

const loreDisclosureKey = 'ore-prompt-peek-lore-open';

function savedLoreDisclosure(): boolean {
  try { return localStorage.getItem(loreDisclosureKey) === 'true'; }
  catch { return false; }
}

const categories = (): { kind: PromptEntry['kind'] | 'overhead'; label: string }[] => [
  { kind: 'prompt', label: t("prompt_peek.prompt") }, { kind: 'character', label: t("app.character") },
  { kind: 'persona', label: t("libraries.persona") }, { kind: 'lore', label: t("prompt_peek.lore") }, { kind: 'memory', label: t("memory.memory") },
  { kind: 'pinned', label: t('pins.title') },
  { kind: 'history', label: t("app.active_turns") }, { kind: 'draft', label: t("prompt_peek.unsent_input") },
  { kind: 'continuation', label: t('continue.instruction') },
  { kind: 'opening', label: t('opening.instruction') },
  { kind: 'overhead', label: t("prompt_peek.message_framing") },
];

type Gauge = { input: number; limit: number; kind: InputLimitKind; memoryMode?: MemoryMode };

function limitLabel(kind: InputLimitKind, mode?: MemoryMode) {
  return t(kind === 'capacity' ? 'memory.capacity' : mode === 'cache' ? 'memory.input_limit' : 'app.input_target');
}

export function EstimatedInput(gauge: Gauge) {
  const { input, limit, kind, memoryMode } = gauge;
  return <><strong>{t('app.estimated_input_2', { value: input.toLocaleString(locale()), value2: limit.toLocaleString(locale()) })}</strong>{' '}
    <span className="input-limit-label">{limitLabel(kind, memoryMode)}</span><InputMeter {...gauge} /></>;
}

export function RequestInputGauge({ budget }: Pick<RequestPreview, 'budget'>) {
  return <EstimatedInput input={budget.inputTokens} memoryMode={budget.memoryMode} {...requestInputLimit(budget)} />;
}

export function InputMeter({ input, limit, kind, memoryMode }: Gauge) {
  useLocale();
  const status = input > limit ? 'overflow' : input > limit * .9 ? 'near' : 'fits';
  return <span className={`input-meter ${status}`} role="meter" aria-label={t("prompt_peek.input_budget")} aria-valuemin={0} aria-valuemax={Math.max(1, limit)} aria-valuenow={Math.min(input, Math.max(1, limit))} aria-valuetext={limitLabel(kind, memoryMode) + ', ' + t("prompt_peek.of_estimated_tokens", { value: input.toLocaleString(locale()), value2: limit.toLocaleString(locale()), value3: input > limit ? t("interface.over_limit") : '' })}>
    <span style={{ width: `${Math.min(100, input / Math.max(1, limit) * 100)}%` }} />
  </span>;
}

export function BudgetBreakdown({ request, compact = false }: { request: RequestEstimate | RequestPreview; compact?: boolean }) {
  useLocale();
  const { allocations } = 'allocations' in request ? request : requestEstimate(request);
  const content = Object.values(allocations).reduce((sum, tokens) => sum + tokens, 0);
  const buckets = categories().map(category => ({ ...category, tokens: category.kind === 'overhead' ? request.budget.inputTokens - content : allocations[category.kind] ?? 0 })).filter(bucket => bucket.tokens > 0);
  const percent = new Intl.NumberFormat(locale(), { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return <div className="context-breakdown">
    <div className="allocation-bar" role="img" aria-label={buckets.map(bucket => t("prompt_peek.estimated_tokens", { label: bucket.label, value: bucket.tokens.toLocaleString(locale()) })).join(', ')}>{buckets.map(bucket => <span key={bucket.kind} className={`allocation ${bucket.kind}`} style={{ width: `${bucket.tokens / request.budget.inputTokens * 100}%` }} title={`${bucket.label}: ${bucket.tokens.toLocaleString(locale())}`} />)}</div>
    <ul className={compact ? 'allocation-legend compact' : 'allocation-legend'}>{buckets.map(bucket => {
      const share = percent.format(bucket.tokens / request.budget.inputTokens);
      return <li key={bucket.kind}>
        <span><i className={`allocation ${bucket.kind}`} />{bucket.label}</span>
        <span className="allocation-values"><span>{bucket.tokens.toLocaleString(locale())}</span>{' '}<small>{compact ? share : `(${share})`}</small></span>
      </li>;
    })}</ul>
  </div>;
}

function PromptInputSummary({ request }: { request: RequestPreview }) {
  useLocale();
  const { inputTokens, memoryMode } = request.budget;
  const { limit, kind } = requestInputLimit(request.budget);
  const share = (inputTokens / limit).toLocaleString(locale(), { style: 'percent', maximumFractionDigits: 1 });
  return <div className="peek-input-summary">
    <section aria-labelledby="peek-estimated-input">
      <h3 id="peek-estimated-input">{t('prompt_peek.estimated_input')}</h3>
      <p className="peek-token-count"><strong>{inputTokens.toLocaleString(locale())}</strong>{' '}
        {t('prompt_peek.token_unit', { count: inputTokens })}</p>
      <InputMeter input={inputTokens} limit={limit} kind={kind} memoryMode={memoryMode} />
      <p className="peek-limit-share">{t(kind === 'capacity' ? 'prompt_peek.capacity_share' : memoryMode === 'cache' ? 'prompt_peek.limit_share' : 'prompt_peek.target_share',
        { share, limit: limit.toLocaleString(locale()) })}</p>
    </section>
    <section aria-labelledby="peek-input-breakdown">
      <h3 id="peek-input-breakdown">{t('chat_workspace.input_breakdown')}</h3>
      <BudgetBreakdown request={request} compact />
    </section>
  </div>;
}

export function LoreInspection({ request, historical = false }: { request: RequestPreview; historical?: boolean }) {
  useLocale();
  const [page, setPage] = useState(0);
  const lore = request.lore;
  const signature = lore ? `${lore.book.id}:${lore.book.revision}:${lore.epoch}:${lore.outcomes.map(outcome => outcome.id + outcome.status).join(',')}` : '';
  useEffect(() => { setPage(0); }, [signature]);
  if (lore === null) return <p className="small muted">{t("prompt_peek.no_lorebook_was_selected_for_this_request")}</p>;
  if (!lore) return <p className="small muted">{historical ? t("prompt_peek.lore_metadata_is_unavailable_for_this_saved") : t("prompt_peek.no_lorebook_resolution_is_attached_to_this")}</p>;
  if (lore.detailsAvailable) return <section className="lore-inspection" aria-label={t("prompt_peek.resolved_lore")}><h3>{t("prompt_peek.lore_2", { name: lore.book.name })}</h3><p className="small" role="status">{t("prompt_peek.loading_saved_lore_details")}</p></section>;
  const admitted = lore.outcomes.filter(outcome => outcome.status === 'admitted').length;
  const last = Math.max(0, Math.ceil(lore.outcomes.length / 50) - 1), shown = Math.min(page, last);
  return <section className="lore-inspection" aria-label={t("prompt_peek.resolved_lore")}><h3>{t("prompt_peek.lore_2", { name: lore.book.name })}</h3><p className="small">{t("prompt_peek.book_revision_admitted_evaluated_estimated_tokens", { revision: lore.book.revision, admitted: admitted, length: lore.outcomes.length, value: lore.tokens.toLocaleString(locale()), value2: lore.pressure ? t("interface.pressure_exclusions_applied") : '' })}</p><p className="small muted">{historical ? t("prompt_peek.this_saved_resolution_retains_the_original_entry") : t("prompt_peek.resolved_against_original_recent_messages_including_unsent")}</p>
    <LoreDiagnostics diagnostics={lore.diagnostics} />
    {lore.outcomes.length === 0 && <p className="small muted">{t("prompt_peek.this_book_has_no_entries_to_evaluate")}</p>}
    {lore.outcomes.slice(shown * 50, (shown + 1) * 50).map(outcome => <details className={`lore-outcome ${outcome.status}`} key={outcome.id}>
      <DisclosureSummary>{t("prompt_peek.est", {
        value: outcome.name || t("lorebook_editor.unnamed_entry"),
        status: stateLabel(outcome.status),
        value2: outcome.tokens.toLocaleString(locale()),
      })}</DisclosureSummary>
      <p className="small">{loreReasonLabel(outcome.reason)}</p>
      {outcome.destination && <p className="small">{placementLabel(outcome.destination.placement)}, {stateLabel(outcome.destination.role)}{outcome.destination.placement === 'history' ? t("prompt_peek.depth", { depth: outcome.destination.depth }) : ''}</p>}
      {outcome.text ? <div className="prose">{outcome.text}</div> : <p className="small muted">{t("prompt_peek.no_resolved_prose")}</p>}
    </details>)}
    {last > 0 && <div className="actions lore-pagination"><button type="button" className="secondary" disabled={shown === 0} onClick={() => setPage(shown - 1)}>{t("prompt_peek.previous_lore_page")}</button><span>{t("lorebook_editor.page_of", { value: shown + 1, value2: last + 1 })}</span><button type="button" className="secondary" disabled={shown === last} onClick={() => setPage(shown + 1)}>{t("prompt_peek.next_lore_page")}</button></div>}
  </section>;
}

export function requestWarnings(request?: RequestPreview | null): MessageText[] {
  return request?.warnings?.map((warning, index) => request.warningMessages?.[index] ?? warning) ?? [];
}

export function PromptPeek({ request, stale, close, error, retry }: { request: RequestPreview | null; stale: boolean; close: () => void; error?: string; retry?: () => void }) {
  useLocale();
  const [loreOpen, setLoreOpen] = useState(savedLoreDisclosure);
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => openModal(dialog.current), []);
  const entries = new Map(request?.layout?.map(part => [part.messageIndex, part]));
  return <ModalDialog ref={dialog} className="prompt-peek prompt-peek-dialog" aria-labelledby="prompt-peek-title" onDismiss={close}>
    <div className={request || error ? "peek-content" : "peek-content peek-counting"}><div className="peek-heading"><div><p className="eyebrow">{t("prompt_peek.current_input")}</p><h2 id="prompt-peek-title">{t("app.prompt_peek")}</h2></div><button className="secondary" onClick={close} title={t("prompt_peek.close_peek")}><Icon name="Close" /><span className="sr-only">{t("prompt_peek.close_peek")}</span></button></div>
      {request ? <>
      <p className="small muted">{t("prompt_peek.resolved_messages_in_model_order_including_unsent")}</p>
      <WarningMessages messages={[...(stale ? [message("prompt_peek.memory_is_out_of_date_repair_and")] : []), ...requestWarnings(request)]} />
      <PromptInputSummary request={request} />
      {!stale && request.cacheForecast && <CacheForecastPanel forecast={request.cacheForecast} view="peek" />}
      {request.lore && <details className="peek-lore" open={loreOpen}>
        <DisclosureSummary onClick={event => {
          event.preventDefault();
          const open = !loreOpen;
          setLoreOpen(open);
          try { localStorage.setItem(loreDisclosureKey, String(open)); }
          catch { /* The disclosure remains usable when browser preferences cannot be saved. */ }
        }}>{t("prompt_peek.resolved_lore")}</DisclosureSummary>
        <LoreInspection request={request} />
      </details>}
      <div className="peek-prompt-heading"><h3>{t('prompt_peek.assembled_prompt')}</h3>
        <CopyText text={() => promptText(requestMessages(request))} label={t('prompt_peek.copy_prompt')} manualLabel={t('prompt_peek.copy_prompt_manually')} />
      </div>
      <section className="prompt-message-list" aria-label={t("prompt_peek.assembled_prompt")}><PromptMessages request={request} entries={entries} /></section>
      <details><DisclosureSummary>{t("prompt_peek.effective_request_parameters")}</DisclosureSummary><pre>{JSON.stringify(requestParameters(request), null, 2)}</pre></details>
      </> : error ? <InlineNotice message={error}>
        {retry && <button type="button" className="secondary" onClick={retry}>{t('app.retry_preview')}</button>}
      </InlineNotice> : <p role="status">{t('app.counting_current_input')}</p>}
    </div>
  </ModalDialog>;
}

function PromptMessages({ request, entries }: { request: RequestPreview; entries: Map<number, PromptEntry> }) {
  useLocale();
  return requestMessages(request).map((value, index) =>
    <PromptMessage key={index} value={value} index={index} part={entries.get(index)} />);
}

export function promptMessageLabel(part?: PromptEntry) {
  return formatMessage(part?.labelMessage ?? part?.label) || t('prompt_peek.message');
}

export function PromptMessage({ value, index, part, tokens = part?.tokens, excerpt }: {
  value: WireMessage; index: number; part?: PromptEntry; tokens?: number; excerpt?: string;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const label = promptMessageLabel(part);
  return <details className={`prompt-message ${part?.kind ?? 'prompt'}`} onToggle={event => setOpen(event.currentTarget.open)}>
    <DisclosureSummary>
      <span className="message-order">{index + 1}</span>
      <span className="message-label">
        {excerpt === undefined ? label : <FadingLabel className="message-title" label={label} />}
        <small>{stateLabel(value.role)}</small>
        {excerpt !== undefined && <span className="message-excerpt">{excerpt}</span>}
      </span>
      <span className="message-size">{t('prompt_peek.est_2', { value: tokens?.toLocaleString(locale()) ?? '—' })}</span>
    </DisclosureSummary>
    {open && <>
      {part?.pinnedSources && <ul className="small muted">{part.pinnedSources.map(source =>
        <li key={source.turnId}>{t('app.turn', { ordinal: source.ordinal })}</li>)}</ul>}
      <div className="prose">{value.content}</div>
    </>}
  </details>;
}
