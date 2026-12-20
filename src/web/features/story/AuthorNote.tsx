import { InlineNotice } from '../../ui/InlineNotice';
import { GuidanceSection } from './GuidanceSection';
import type { NoteDraft } from './useAuthorNote';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { activeAutomaticGuidance, type AuthorNote as Note, type AuthorNoteStatus } from '../../../shared/author-note';
import { openModal } from '../../ui/dialogs/dialog-focus';
import { ModalDialog } from '../../ui/dialogs/ModalDialog';
import { Dropdown } from '../../ui/controls/Controls';
import { EditorTokenEstimates, EditorTokenLabel } from '../../ui/editors/EditorTokenEstimate';
import { Icon } from '../../ui/Icon';
import { errorText, formatMessage, message, t, useLocale } from '../../localization/localization';
import { WarningDetails } from '../../ui/dialogs/WarningDialog';
import { stateLabel } from '../../localization/localization-labels';
import type { SettingsAutosave } from '../../workspace/sync/settings-autosave';

export function useAuthorNoteSaveNotice(saving: boolean, error: unknown) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!saving) return;
    const timer = window.setTimeout(() => setSlow(true), 1000);
    return () => window.clearTimeout(timer);
  }, [saving]);
  if (error != null) return { title: t('notice.guidance_save'), tone: 'error', message: t('author_note.failed', { error: formatMessage(errorText(error)) }) } as const;
  if (saving && slow) return { tone: 'neutral', message: t('author_note.slow') } as const;
  return null;
}

export function AuthorNoteDialog({ note, editor, chat, revision, viewVersion, pending, learning, restore, locked, preparing, missingMessages, saving, error, storageError, close }: {
  note: Note; editor: SettingsAutosave<NoteDraft, AuthorNoteStatus>;
  chat: string; revision: number; viewVersion: number | null; pending: boolean; learning: boolean; restore: (version: number) => Promise<boolean>; locked: boolean; preparing: boolean; missingMessages: boolean;
  saving: boolean; error: unknown; storageError: boolean; close: () => void;
}) {
  useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const estimateId = useId();
  const depthErrorId = useId();
  const [depth, setDepth] = useState(String(note.depth));
  const saveNotice = useAuthorNoteSaveNotice(saving, error);
  const validDepth = /^\d+$/.test(depth) && Number(depth) <= 1000;
  useEffect(() => { setDepth(String(note.depth)); }, [note.depth]);
  useLayoutEffect(() => openModal(dialog.current), []);
  return createPortal(<ModalDialog ref={dialog} className="prompt-peek author-note-dialog" aria-labelledby={title}
    onDismiss={close}>
    <EditorTokenEstimates><div className="peek-content">
      <div className="peek-heading"><h2 id={title}>{t('guidance.dialog_title')}</h2>
        <button type="button" className="secondary" aria-label={t('guidance.close')} onClick={close}><Icon name="Close" /></button></div>
      {locked && <p className="small muted" role="status">{t(learning ? 'guidance.running' : preparing ? 'app.preparing_memory' : 'author_note.locked')}</p>}
      <label>
        <EditorTokenLabel id={estimateId} label={t('author_note.title')} value={note.prompt} options={{ omitBlank: true }} />
        <textarea rows={12} maxLength={100_000} value={note.prompt} disabled={locked} aria-label={t('author_note.title')}
          aria-describedby={estimateId} onChange={event => editor.update({ prompt: event.target.value })} />
      </label>
      <div className="author-note-controls">
        <label>{t('author_note.depth')}<input type="text" inputMode="numeric" pattern="[0-9]+" value={depth} disabled={locked}
          aria-label={t('author_note.depth')} aria-invalid={!validDepth || undefined} aria-describedby={validDepth ? undefined : depthErrorId} onBlur={() => { if (!validDepth) setDepth(String(note.depth)); }}
          onChange={event => {
            const value = event.target.value;
            setDepth(value);
            if (/^\d+$/.test(value) && Number(value) <= 1000) editor.update({ depth: Number(value) });
          }} />{!validDepth && <small id={depthErrorId} className="editor-field-error" role="alert">{t('author_note.depth_invalid')}</small>}</label>
        <label>{t('author_note.role')}<Dropdown aria-label={t('author_note.role')} value={note.role} disabled={locked} onChange={role => {
          if (role === 'system' || role === 'user' || role === 'assistant') editor.update({ role });
        }} options={(['system', 'user', 'assistant'] as const).map(role => ({ value: role, label: stateLabel(role) }))} /></label>
      </div>
      <p className="small muted">{t('author_note.depth_help')}</p>
      <GuidanceSection chat={chat} revision={revision} initialVersion={viewVersion} value={note.guidance ?? ''}
        automaticGuidanceEnabled={note.automaticGuidanceEnabled ?? false} setAutomaticGuidanceEnabled={automaticGuidanceEnabled => editor.update({ automaticGuidanceEnabled })}
        locked={locked} pending={pending} change={(guidance, session) => editor.update({ guidance, session })} restore={restore} />
      {missingMessages && (note.prompt.trim() || activeAutomaticGuidance(note).trim()) && <WarningDetails message={message('author_note.messages_missing')} />}
      {storageError && <InlineNotice title={t('notice.guidance_storage')} message={t('author_note.storage_failed')} />}
      {saveNotice && (saveNotice.tone === 'error' ? <InlineNotice {...saveNotice}>
        <button type="button" className="secondary" disabled={saving || locked} onClick={() => void editor.retry()}>{t('settings.retry')}</button>
      </InlineNotice> : <p className="small muted" role="status">{saveNotice.message}</p>)}
    </div></EditorTokenEstimates>
  </ModalDialog>, document.body);
}
