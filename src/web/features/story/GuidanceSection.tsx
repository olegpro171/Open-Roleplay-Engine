import { InlineNotice, ReadFailure } from '../../ui/InlineNotice';
import { useBranchReads } from '../../workspace/sync/retained-reads';
import { useRetainedRead } from '../../workspace/sync/useRetainedRead';
import { DisclosureSummary } from '../../ui/DisclosureSummary';
import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { z } from 'zod';
import { guideComparisonSchema, guideVersionSchema, type GuideVersion } from '../../../shared/guidance';
import { api } from '../../platform/api';
import { locale, t, useLocale } from '../../localization/localization';
import { newId } from '../../platform/uuid';
import { LiveEditorTokenCount } from '../../ui/editors/EditorTokenEstimate';

const TextComparison = lazy(() => import('../../ui/TextComparison').then(module => ({ default: module.TextComparison })));

function sourceLabel(entry: GuideVersion) {
  if (entry.kind === 'manual') return t('guidance.manual');
  return entry.kind === 'edit' ? t('guidance.edit', { turn: entry.source })
    : t('guidance.restored', { version: entry.source });
}

export function GuidanceSection({ chat, revision, initialVersion, value, automaticGuidanceEnabled, setAutomaticGuidanceEnabled, locked, pending, change, restore }: {
  chat: string; revision: number; initialVersion: number | null; value: string; locked: boolean; pending: boolean;
  automaticGuidanceEnabled: boolean; setAutomaticGuidanceEnabled: (enabled: boolean) => void;
  change: (value: string, session: string) => void; restore: (version: number) => Promise<boolean>;
}) {
  useLocale();
  const title = useId();
  const learningHelp = useId();
  const estimateId = useId();
  const comparisonHeading = useRef<HTMLHeadingElement>(null);
  const reveal = useRef(initialVersion !== null);
  const session = useRef<string | null>(null);
  const [open, setOpen] = useState(initialVersion !== null);
  const [before, setBefore] = useState<number | null>(null);
  const [selected, select] = useState(initialVersion);
  const [restoreFailed, setRestoreFailed] = useState(false);
  const retained = useBranchReads();
  const path = `/chats/${chat}/guidance/versions`;
  const visible = automaticGuidanceEnabled && open;
  const versions = useRetainedRead(retained.guidePages, visible ? JSON.stringify([revision, before]) : null, async signal =>
    z.array(guideVersionSchema).parse(await api(path + (before === null ? '' : '?before=' + before), 'GET', undefined, signal)));
  const comparison = useRetainedRead(retained.comparisons, visible && selected !== null ? JSON.stringify([revision, selected]) : null,
    async signal => guideComparisonSchema.parse(await api(path + '/' + selected, 'GET', undefined, signal)));
  const failure = versions.error || comparison.error;
  useEffect(() => {
    if (reveal.current && comparison.value && comparisonHeading.current) {
      reveal.current = false;
      comparisonHeading.current.focus();
      comparisonHeading.current.scrollIntoView({ block: 'start' });
    }
  }, [versions.value, comparison.value]);
  const older = versions.value?.at(-1)?.version ?? 0;
  function edit(text: string) {
    session.current ??= newId();
    change(text, session.current);
  }
  return <section className="guidance-section" aria-labelledby={title}>
    <h3 className="editor-token-label" aria-labelledby={title}>
      <span id={title}>{t('guidance.title')}</span>
      {automaticGuidanceEnabled && <LiveEditorTokenCount id={estimateId} value={value} options={{ omitBlank: true }} />}
    </h3>
    <label className="checkbox guidance-learning">
      <input type="checkbox" checked={automaticGuidanceEnabled} disabled={locked} aria-describedby={automaticGuidanceEnabled ? learningHelp : undefined}
        onChange={event => setAutomaticGuidanceEnabled(event.target.checked)} />
      {t('guidance.enabled')}
    </label>
    {automaticGuidanceEnabled && <>
      <p id={learningHelp} className="small muted">{t('guidance.enabled_help')}</p>
      <textarea aria-labelledby={title} aria-describedby={estimateId} rows={4} maxLength={100_000} value={value} disabled={locked}
        onFocus={() => { session.current = newId(); }} onChange={event => edit(event.target.value)} />
      <p className="small muted">{t('guidance.help')}</p>
      <button className="quiet" type="button" disabled={locked || !value} onClick={() => { session.current = newId(); edit(''); }}>{t('guidance.clear')}</button>
      <details open={open} onToggle={event => setOpen(event.currentTarget.open)}>
        <DisclosureSummary>{t('guidance.history')}</DisclosureSummary>
        {open && (failure ? <ReadFailure message={failure} retry={() => { if (versions.error) versions.retry(); if (comparison.error) comparison.retry(); }} /> : !versions.value
          ? <p role="status">{t('app.loading_history')}</p> : <>
            <div className="guidance-versions">
              {versions.value.map(entry => <button key={entry.version} type="button" className="quiet" aria-pressed={selected === entry.version}
                onClick={() => { setRestoreFailed(false); select(entry.version); }}>#{entry.version}, {sourceLabel(entry)}, <time dateTime={entry.updatedAt}>
                  {new Date(entry.updatedAt).toLocaleString(locale())}</time></button>)}
              {older <= 1 && <button type="button" className="quiet" aria-pressed={selected === 0} onClick={() => { setRestoreFailed(false); select(0); }}>{t('guidance.initial')}</button>}
              {older > 1 && <button type="button" className="secondary" onClick={() => setBefore(older)}>{t('guidance.older')}</button>}
              {before !== null && <button type="button" className="secondary" onClick={() => setBefore(null)}>{t('guidance.latest')}</button>}
            </div>
            {selected !== null && !comparison.value && <p role="status">{t('app.loading_history')}</p>}
            {selected !== null && comparison.value && <>
              <h3 ref={comparisonHeading} tabIndex={-1}>{t('guidance.selected')} #{selected}</h3>
              <Suspense fallback={<p role="status">{t('app.loading_history')}</p>}><TextComparison original={comparison.value.previous} value={comparison.value.text}
                originalLabel={t('guidance.previous')} modifiedLabel={t('guidance.selected')} /></Suspense>
              <div className="actions">
                <button type="button" className="secondary" disabled={locked || pending}
                  onClick={() => { void restore(selected).then(saved => { setRestoreFailed(!saved); if (saved) { setBefore(null); select(null); } }); }}>
                  {t('guidance.restore')}</button>
              </div>
              {restoreFailed && <InlineNotice message={t('guidance.restore_failed')} />}
            </>}
          </>)}
      </details>
    </>}
  </section>;
}
