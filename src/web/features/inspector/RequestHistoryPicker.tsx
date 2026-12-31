import { FadingLabel } from '../../ui/controls/FadingLabel';
import { useState, useId, useLayoutEffect, useRef } from 'react';
import { ReadFailure } from '../../ui/InlineNotice';
import { createPortal } from 'react-dom';
import type { InspectorAttempt } from '../../../shared/request-history';
import { dismissModalFromAction, openModal } from '../../ui/dialogs/dialog-focus';
import { Icon } from '../../ui/Icon';
import { locale, t, useLocale } from '../../localization/localization';
import { resultLabel, stateLabel } from '../../localization/localization-labels';
import { ModalDialog } from '../../ui/dialogs/ModalDialog';
import { PageSelector } from '../../ui/controls/PageSelector';
import type { RequestHistory } from './useRequestHistory';

function attemptAction(attempt: InspectorAttempt) {
  const keys = { impersonate: 'impersonate.action', continuation: 'continue.action', regeneration: 'turn_controls.regenerate', response: 'inspector.reply', extract: 'inspector.extract_summary', promote: 'inspector.promote_summaries', repair: 'inspector.repair_summary', guidance: 'guidance.title' } as const;
  const kind = t(keys[attempt.kind]);
  const { summaryRange, attemptNumber } = attempt;
  const parts: string[] = [];
  if (summaryRange) {
    const { first, last, level } = summaryRange;
    const range = first === last ? t('app.turn', { ordinal: first }) : t('search.turn_range', { first, last });
    parts.push(t('memory_timeline.l', { value: level }), range);
  }
  if (attemptNumber) parts.push(t('inspector.attempt_number', { number: attemptNumber }));
  if (parts.length) return parts.join(', ') + ' — ' + kind;
  return attempt.turnOrdinal ? t('inspector.turn_action', { turn: attempt.turnOrdinal, kind }) : kind;
}

function attemptDate(attempt: InspectorAttempt) {
  const date = attempt.createdAt ? new Date(attempt.createdAt) : null;
  return date && !Number.isNaN(date.valueOf()) ? date.toLocaleString(locale()) : t('inspector.date_unavailable');
}

export function attemptLabel(attempt: InspectorAttempt) {
  return t('inspector.attempt', { kind: attemptAction(attempt), date: attemptDate(attempt), status: attemptStatus(attempt) });
}

function attemptStatus(attempt: InspectorAttempt) {
  const status = stateLabel(attempt.status);
  if (!attempt.requestAvailable && attempt.status !== 'running') return `${t('inspector.not_sent')} — ${status}`;
  return attempt.resultStatus ? `${resultLabel(attempt.resultStatus)} — ${status}` : status;
}

export function RequestSourcePicker({ history, selectedId, label, select, compareFrom }: {
  history: RequestHistory;
  selectedId: string;
  label: string;
  select: (id: string) => void;
  compareFrom?: string;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const title = t(compareFrom ? 'inspector.compare_with' : 'app.inspect_request');
  return <>
    <label className="inspector-source">{title}
      <button className="select-trigger" type="button" aria-label={title} aria-description={label}
        aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        <FadingLabel className="select-label" label={label} /><Icon name="ArrowShortBottom" />
      </button>
    </label>
    {open && <RequestHistoryPicker history={history} selectedId={selectedId} compareFrom={compareFrom} close={() => setOpen(false)}
      select={id => { select(id); setOpen(false); }} />}
    {!compareFrom && !open && history.error && <ReadFailure message={history.error} retry={history.retry} />}
  </>;
}

function RequestHistoryPicker({ history, selectedId, select, close, compareFrom }: {
  history: RequestHistory; selectedId: string; select: (id: string) => void; close: () => void; compareFrom?: string;
}) {
  useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const title = useId();
  useLayoutEffect(() => openModal(dialog.current), []);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [history.page]);
  useLayoutEffect(() => {
    const node = list.current;
    const selected = node?.querySelector('[aria-current=true]');
    if (node && selected) node.scrollTop = Math.max(0, selected.getBoundingClientRect().bottom - node.getBoundingClientRect().bottom + 4);
  }, []);
  const choose = (id: string) => dismissModalFromAction(dialog.current, () => select(id));
  return createPortal(<ModalDialog ref={dialog} className="catalog-dialog request-picker" aria-labelledby={title} onDismiss={close}>
    <header className="request-picker-heading">
      <h2 id={title}>{t(compareFrom ? 'inspector.compare_with' : 'inspector.choose_request')}</h2>
      <button className="quiet" type="button" aria-label={t('reasoning.close')}
        onClick={() => dismissModalFromAction(dialog.current, close)}><Icon name="Close" /></button>
    </header>
    <button className="quiet request-picker-preview" type="button" aria-current={!selectedId || undefined} onClick={() => choose('')}>
      <span>{t(compareFrom ? 'inspector.next_story_request' : 'app.current_request')}</span>{!selectedId && <Icon name="Check" />}
    </button>
    <h3 className="request-picker-subheading">{t('inspector.history')}</h3>
    {history.error && <ReadFailure message={history.error} retry={history.retry} />}
    <div ref={list} className="request-picker-list" aria-busy={history.loading}>
      {history.items.map(item => <button key={item.id} className="quiet request-picker-row" type="button"
        aria-current={item.id === selectedId || undefined} disabled={history.loading || Boolean(compareFrom && (!item.requestAvailable || item.id === compareFrom))} onClick={() => choose(item.id)}>
        <span className="request-picker-turn"><strong>{attemptAction(item)}</strong><small>{attemptDate(item)}</small></span>
        <span className="request-picker-status">{attemptStatus(item)}{item.id === selectedId && <Icon name="Check" />}</span>
      </button>)}
      {!history.items.length && !history.error && <p className="muted small" role="status">{t(history.loading ? 'app.loading_history' : 'inspector.empty_history')}</p>}
    </div>
    {history.totalPages > 1 && <footer className="request-picker-footer">
      <PageSelector page={history.page} total={history.totalPages} groupLabel={t('inspector.history')} pageLabel={t('inspector.page')}
        selectionIdentity={selectedId} choose={history.move} />
    </footer>}
  </ModalDialog>, document.body);
}
