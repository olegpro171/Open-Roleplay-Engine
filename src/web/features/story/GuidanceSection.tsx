import { useEffect, useId, useRef, useState } from 'react';
import { t, useLocale } from '../../localization/localization';
import { newId } from '../../platform/uuid';
import { LiveEditorTokenCount } from '../../ui/editors/EditorTokenEstimate';
import { Icon } from '../../ui/Icon';
import { GuidanceHistory } from './GuidanceHistory';

export function GuidanceSection({ chat, revision, initialVersion, value, automaticGuidanceEnabled, setAutomaticGuidanceEnabled, locked, pending, change, restore }: {
  chat: string; revision: number; initialVersion: number | null; value: string; locked: boolean; pending: boolean;
  automaticGuidanceEnabled: boolean; setAutomaticGuidanceEnabled: (enabled: boolean) => void;
  change: (value: string, session: string) => void; restore: (version: number) => Promise<boolean>;
}) {
  useLocale();
  const title = useId();
  const learningHelp = useId();
  const estimateId = useId();
  const session = useRef<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [version, setVersion] = useState(initialVersion);
  // A View change shortcut must open history after the parent Guidance dialog.
  useEffect(() => { if (initialVersion !== null) setOpen(true); }, [initialVersion]);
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
      <div className="guidance-tools">
        <button className="quiet" type="button" disabled={locked || !value} onClick={() => { session.current = newId(); edit(''); }}>{t('guidance.clear')}</button>
        <button className="quiet" ref={trigger} type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
          <Icon name="List" />{t('guidance.history')}
        </button>
      </div>
      {open && <GuidanceHistory chat={chat} revision={revision} version={version} select={setVersion}
        locked={locked || pending} restore={restore} opener={trigger.current} close={() => setOpen(false)} />}
    </>}
  </section>;
}
