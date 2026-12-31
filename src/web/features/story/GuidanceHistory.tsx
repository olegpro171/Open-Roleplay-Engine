import { lazy, Suspense, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { z } from 'zod';
import { guideComparisonSchema, guideVersionSchema, type GuideVersion } from '../../../shared/guidance';
import { t, useLocale } from '../../localization/localization';
import { api } from '../../platform/api';
import { ActivityTime, useActivityFormats } from '../../ui/ActivityTime';
import { Icon } from '../../ui/Icon';
import { InlineNotice, ReadFailure } from '../../ui/InlineNotice';
import { dismissModalFromAction, openModal } from '../../ui/dialogs/dialog-focus';
import { DialogActions } from '../../ui/dialogs/DialogActions';
import { ModalDialog } from '../../ui/dialogs/ModalDialog';
import { PickerHeading, PickerSymbol } from '../../ui/dialogs/PickerParts';
import { useBranchReads } from '../../workspace/sync/retained-reads';
import { useRetainedRead } from '../../workspace/sync/useRetainedRead';

const TextComparison = lazy(() => import('../../ui/TextComparison').then(module => ({ default: module.TextComparison })));

function sourceLabel(entry: GuideVersion) {
  if (entry.kind === 'manual') return t('guidance.manual');
  return entry.kind === 'edit' ? t('guidance.edit', { turn: entry.source })
    : t('guidance.restored', { version: entry.source });
}

function VersionList({ entries, current, selected, choose, disabled }: {
  entries: GuideVersion[]; current: number; selected: number; choose: (version: number) => void; disabled: boolean;
}) {
  const formats = useActivityFormats();
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = list.current?.querySelector('[aria-pressed=true]');
    row?.scrollIntoView({ block: 'nearest' });
  }, [entries, selected]);

  function row(version: number, entry?: GuideVersion) {
    const active = version === selected;
    const icon = entry?.kind === 'edit' ? 'ChatOutline' : entry?.kind === 'manual' ? 'EditOutline' : 'Refresh';
    return <div key={version} className="guide-version">
      <button type="button" className="quiet guide-choice" disabled={disabled}
        aria-pressed={active} aria-current={current === version || undefined} onClick={() => choose(version)}>
        <PickerSymbol selected={active} icon={icon} />
        <strong>#{version}</strong>
        <span>{entry ? sourceLabel(entry) : t('guidance.initial')}</span>
        {current === version && <span className="picker-current">{t('guidance.current')}</span>}
      </button>
      {entry && <div className="guide-date">
        {current === version && <span>{t('guidance.current')}</span>}
        <ActivityTime key={entry.updatedAt} labelKey="guidance.updated_at" timestamp={entry.updatedAt}
          messageTime={Date.parse(entry.updatedAt)} dateFormat={formats.date} details={formats} />
      </div>}
    </div>;
  }
  return <div className="guidance-versions" ref={list}>
    {entries.map(entry => row(entry.version, entry))}
    {(entries.at(-1)?.version ?? 0) <= 1 && row(0)}
  </div>;
}

export function GuidanceHistory({ chat, revision, version, select, locked, restore, opener, close }: {
  chat: string; revision: number; version: number | null; select: (version: number | null) => void;
  locked: boolean; restore: (version: number) => Promise<boolean>; opener: HTMLButtonElement | null; close: () => void;
}) {
  useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [before, setBefore] = useState<number | null>(null);
  const [confirmRevision, setConfirmRevision] = useState<number | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreFailed, setRestoreFailed] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => openModal(dialog.current, opener), [opener]);

  const retained = useBranchReads();
  const path = `/chats/${chat}/guidance/versions`;
  const latest = useRetainedRead(retained.guidePages, JSON.stringify([revision, null]), async signal =>
    z.array(guideVersionSchema).parse(await api(path, 'GET', undefined, signal)));
  const current = latest.value?.[0]?.version ?? 0;
  // A notification or a reopened selection may refer to an earlier page.
  const oldest = latest.value?.at(-1)?.version ?? 0;
  const cursor = before ?? (version !== null && version < oldest && oldest > 1 ? version + 1 : null);
  const older = useRetainedRead(retained.guidePages, cursor === null ? null : JSON.stringify([revision, cursor]), async signal =>
    z.array(guideVersionSchema).parse(await api(path + '?before=' + cursor, 'GET', undefined, signal)));
  const page = cursor === null ? latest : older;
  const entries = page.value;
  const last = entries?.at(-1)?.version ?? 0;
  const selected = version ?? entries?.[0]?.version ?? 0;
  const comparison = useRetainedRead(retained.comparisons, selected > 0 && entries && latest.value ? JSON.stringify([revision, selected]) : null,
    async signal => guideComparisonSchema.parse(await api(path + '/' + selected, 'GET', undefined, signal)));
  const failure = latest.error ? latest : page;
  const ready = entries && latest.value && (selected === 0 || comparison.value);
  const confirming = confirmRevision === revision && selected !== current;
  useLayoutEffect(() => { if (confirming) cancel.current?.focus(); }, [confirming]);
  function choose(next: number | null) {
    setConfirmRevision(null);
    setRestoreFailed(false);
    select(next);
  }
  function move(cursor: number | null) {
    setBefore(cursor);
    choose(null);
  }
  function dismiss() {
    if (restoring) return;
    if (!confirming) return close();
    flushSync(() => setConfirmRevision(null));
    action.current?.focus({ preventScroll: true });
  }
  async function apply() {
    if (locked || !ready || restoring || !confirming) return;
    setRestoring(true);
    setConfirmRevision(null);
    try {
      if (await restore(selected)) move(null);
      else setRestoreFailed(true);
    } finally {
      setRestoring(false);
    }
  }
  const loading = <p role="status" className="guide-loading">{t('app.loading_history')}</p>;
  return createPortal(<ModalDialog ref={dialog} className="catalog-dialog guidance-history picker-content" aria-labelledby={title} onDismiss={dismiss}>
    <PickerHeading id={title} title={t('guidance.history')} count={latest.value && current}
      closeLabel={t('guidance.close_history')} close={() => dismissModalFromAction(dialog.current, close)} disabled={restoring} />
    <p className="guide-caption"><Icon name="List" />{t('guidance.title')}</p>
    <div className="guide-body">
      {failure.error ? <ReadFailure message={failure.error} retry={failure.retry} /> : !entries || !latest.value ? loading : <>
        <VersionList entries={entries} selected={selected} current={current} choose={choose} disabled={restoring} />
        {(last > 1 || cursor !== null) && <div className="guide-pages">
          {last > 1 && <button type="button" className="quiet" disabled={restoring} onClick={() => move(last)}>{t('guidance.older')}</button>}
          {cursor !== null && <button type="button" className="quiet" disabled={restoring} onClick={() => move(null)}>{t('guidance.latest')}</button>}
        </div>}
        <section className="guide-comparison">
          <h3>{t('guidance.selected', { version: selected })}</h3>
          {selected === 0 ? <p className="muted">{t('guidance.initial')}</p>
            : comparison.error ? <ReadFailure message={comparison.error} retry={comparison.retry} />
            : !comparison.value ? loading : <Suspense fallback={loading}>
              <TextComparison key={selected} original={comparison.value.previous} value={comparison.value.text}
                originalLabel={t('guidance.previous', { version: selected - 1 })} modifiedLabel={t('guidance.selected', { version: selected })} />
            </Suspense>}
        </section>
      </>}
    </div>
    <footer className="guide-footer">
      {restoreFailed && <InlineNotice message={t('guidance.restore_failed')} />}
      {ready && (selected === current ? <span role="status">{t('guidance.current_version', { version: current })}</span>
        : confirming ? <>
          <span>{t('guidance.restore_prompt', { version: selected })}</span>
          <DialogActions cancel={<button ref={cancel} type="button" className="secondary" onClick={dismiss}>{t('character_import.cancel')}</button>}>
            <button type="button" disabled={locked || restoring} onClick={() => void apply()}>{t('guidance.confirm_restore')}</button>
          </DialogActions>
        </> : <button ref={action} type="button" disabled={locked || restoring} onClick={() => setConfirmRevision(revision)}>
          <Icon name="Refresh" />{t('guidance.restore', { version: selected })}
        </button>)}
    </footer>
  </ModalDialog>, document.body);
}
