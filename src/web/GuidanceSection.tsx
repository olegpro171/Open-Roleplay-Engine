import { DisclosureSummary } from './DisclosureSummary';
import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { z } from 'zod';
import { guideComparisonSchema, guideVersionSchema, type GuideVersion } from '../shared/guidance';
import { api } from './api';
import { errorText, formatMessage, locale, t, useLocale, type MessageText } from './localization';
import { newId } from './uuid';
import { LiveEditorTokenCount } from './EditorTokenEstimate';

const TextComparison = lazy(() => import('./TextComparison').then(module => ({ default: module.TextComparison })));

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
  const [retry, setRetry] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; versions: GuideVersion[]; comparison: z.infer<typeof guideComparisonSchema> | null } | null>(null);
  const [failure, setFailure] = useState<{ key: string; text: MessageText } | null>(null);
  const key = JSON.stringify([chat, revision, before, selected, retry]);
  const path = `/chats/${chat}/guidance/versions`;
  useEffect(() => {
    if (!automaticGuidanceEnabled || !open) return;
    const controller = new AbortController();
    const read = (suffix: string) => api<unknown>(path + suffix, 'GET', undefined, controller.signal);
    Promise.all([
      read(before === null ? '' : '?before=' + before).then(data => z.array(guideVersionSchema).parse(data)),
      selected === null ? null : read('/' + selected).then(data => guideComparisonSchema.parse(data)),
    ]).then(([versions, comparison]) => {
      if (!controller.signal.aborted) setLoaded({ key, versions, comparison });
    }).catch(error => {
      if (!controller.signal.aborted) setFailure({ key, text: errorText(error) });
    });
    return () => controller.abort();
  }, [automaticGuidanceEnabled, open, key]);
  const page = loaded?.key === key ? loaded : null;
  useEffect(() => {
    if (reveal.current && page?.comparison && comparisonHeading.current) {
      reveal.current = false;
      comparisonHeading.current.focus();
      comparisonHeading.current.scrollIntoView({ block: 'start' });
    }
  }, [page]);
  const older = page?.versions.at(-1)?.version ?? 0;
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
        {open && (failure?.key === key ? <p role="alert">{formatMessage(failure.text)} <button type="button" className="secondary"
          onClick={() => setRetry(value => value + 1)}>{t('app.retry_loading')}</button></p> : !page
          ? <p role="status">{t('app.loading_history')}</p> : <>
            <div className="guidance-versions">
              {page.versions.map(entry => <button key={entry.version} type="button" className="quiet" aria-pressed={selected === entry.version}
                onClick={() => { setRestoreFailed(false); select(entry.version); }}>#{entry.version} · {sourceLabel(entry)} · <time dateTime={entry.updatedAt}>
                  {new Date(entry.updatedAt).toLocaleString(locale())}</time></button>)}
              {older <= 1 && <button type="button" className="quiet" aria-pressed={selected === 0} onClick={() => { setRestoreFailed(false); select(0); }}>{t('guidance.initial')}</button>}
              {older > 1 && <button type="button" className="secondary" onClick={() => setBefore(older)}>{t('guidance.older')}</button>}
              {before !== null && <button type="button" className="secondary" onClick={() => setBefore(null)}>{t('guidance.latest')}</button>}
            </div>
            {selected !== null && page.comparison && <>
              <h3 ref={comparisonHeading} tabIndex={-1}>{t('guidance.selected')} #{selected}</h3>
              <Suspense fallback={<p role="status">{t('app.loading_history')}</p>}><TextComparison original={page.comparison.previous} value={page.comparison.text}
                originalLabel={t('guidance.previous')} modifiedLabel={t('guidance.selected')} /></Suspense>
              <button type="button" className="secondary" disabled={locked || pending}
                onClick={() => { void restore(selected).then(saved => { setRestoreFailed(!saved); if (saved) { setBefore(null); select(null); } }); }}>
                {t('guidance.restore')}</button>
              {restoreFailed && <p role="alert">{t('guidance.restore_failed')}</p>}
            </>}
          </>)}
      </details>
    </>}
  </section>;
}
