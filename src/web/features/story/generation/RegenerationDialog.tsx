import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ModalDialog } from '../../../ui/dialogs/ModalDialog';
import { DialogActions } from '../../../ui/dialogs/DialogActions';
import { openModal, topModal } from '../../../ui/dialogs/dialog-focus';
import { t, useLocale } from '../../../localization/localization';
import { EditorTokenEstimates, LiveEditorTokenCount } from '../../../ui/editors/EditorTokenEstimate';
import { InlineNotice, ReadFailure } from '../../../ui/InlineNotice';
import type { RegenerationEditor } from './useRegenerationDraft';

export type RegenerationDialogOptions = {
  editor: RegenerationEditor;
  isSendKey: (event: KeyboardEvent) => boolean;
  missingMessages: boolean; includePreviousSwipes: boolean; setIncludePreviousSwipes: (value: boolean) => void;
  submit: (guidance: string) => Promise<boolean>;
};

export function RegenerationDialog({ editor, isSendKey, disabled, missingMessages, includePreviousSwipes, setIncludePreviousSwipes, submit, close }: RegenerationDialogOptions & { disabled: boolean; close: () => void }) {
  useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const title = useId();
  const estimateId = useId();
  const swipeHelp = useId();
  const fieldLabel = t('regenerate.field');
  const [, render] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  useLayoutEffect(() => openModal(dialog.current), []);
  useLayoutEffect(() => editor.open(() => render(value => value + 1)), [editor]);
  const conflict = editor.loaded && editor.conflict;
  const error = editor.loaded && editor.error;
  useLayoutEffect(() => {
    // Reveal the choices with room above for the draft, without taking focus from it.
    feedback.current?.scrollIntoView({ block: 'end' });
  }, [conflict, error]);
  const locked = disabled || submitting;
  const canSubmit = editor.loaded && editor.ready && !editor.conflict && !editor.error && !locked;
  const handleSendKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || !isSendKey(event) || !dialog.current?.open || topModal() !== dialog.current) return;
    // Plain Enter still activates the focused button, including Close and Clear.
    if (!event.ctrlKey && !event.metaKey && event.target instanceof HTMLButtonElement) return;
    event.preventDefault();
    if (canSubmit && !event.repeat) field.current?.form?.requestSubmit();
  });
  useEffect(() => {
    // Clicking help text can leave the document body focused while the dialog is open.
    const keyDown = (event: KeyboardEvent) => handleSendKey(event);
    document.addEventListener('keydown', keyDown);
    return () => document.removeEventListener('keydown', keyDown);
  }, []);
  const clear = () => {
    // Use the browser's deletion path so this stays a single undoable field edit.
    field.current?.focus();
    field.current?.select();
    if (!document.execCommand('delete')) editor.change('');
  };
  return createPortal(<ModalDialog ref={dialog} className="prompt-peek regeneration-dialog" aria-labelledby={title} onDismiss={close}>
    <EditorTokenEstimates><form className="peek-content" onSubmit={async event => {
      event.preventDefault();
      if (!canSubmit) return;
      const guidance = editor.text;
      setSubmitting(true);
      try {
        await editor.flush();
        if (!dialog.current?.open || !editor.ready || editor.unsaved || editor.error || editor.text !== guidance) return;
        if (await submit(missingMessages ? '' : guidance)) close();
      } finally { setSubmitting(false); }
    }}>
      <div className="peek-heading"><h2 id={title}>{t('turn_controls.regenerate')}</h2></div>
      <div className="dialog-scroll">
        <div className="regeneration-field">
          <div style={{ visibility: editor.loaded ? 'visible' : 'hidden' }}>
            <LiveEditorTokenCount id={estimateId} value={editor.text} options={{ omitBlank: true }} />
            <textarea ref={field} rows={5} maxLength={100_000} value={editor.text} disabled={locked || !editor.ready || missingMessages}
              aria-label={fieldLabel} aria-describedby={estimateId} placeholder={fieldLabel} onChange={event => editor.change(event.target.value)} />
            <button className="quiet" type="button" disabled={locked || !editor.ready || !editor.text || missingMessages} onClick={clear}>{t('regenerate.clear')}</button>
          </div>
          {!editor.loaded && <span className="muted" role="status">{t('regenerate.loading')}</span>}
        </div>
        {(conflict || error) && <div ref={feedback} className="regeneration-feedback">
          {error && <ReadFailure message={t(editor.unsaved ? 'composer_draft.sync_failed' : 'regenerate.read_failed')}
            label={t('settings.retry')} retry={() => editor.refresh()} />}
          {conflict && <InlineNotice title={t('regenerate.conflict')}>
            <div className="regeneration-saved" tabIndex={0}>{editor.savedText || t('regenerate.saved_empty')}</div>
            <button type="button" className="secondary" onClick={() => editor.resolve(false)}>{t('regenerate.use_saved')}</button>
            <button type="button" className="secondary" onClick={() => editor.resolve(true)}>{t('regenerate.keep_mine')}</button>
          </InlineNotice>}
        </div>}
        <div className="regeneration-swipes">
          <label className="checkbox">
            <input type="checkbox" checked={includePreviousSwipes} disabled={locked} aria-describedby={swipeHelp}
              onChange={event => setIncludePreviousSwipes(event.target.checked)} />
            {t('regenerate.include_swipes')}
          </label>
          <small id={swipeHelp} className="muted">{t('regenerate.include_swipes_help')}</small>
        </div>
        {missingMessages && <p className="small muted">{t('regenerate.messages_missing')}</p>}
      </div>
      <DialogActions cancel={<button type="button" className="secondary" onClick={close}>{t('reasoning.close')}</button>}>
        <button type="submit" disabled={!canSubmit}>{t('turn_controls.regenerate')}</button>
      </DialogActions>
    </form></EditorTokenEstimates>
  </ModalDialog>, document.body);
}
