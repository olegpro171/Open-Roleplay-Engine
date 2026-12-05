import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ModalDialog } from './ModalDialog';
import { openModal } from './dialog-focus';
import { t, useLocale } from './localization';
import { EditorTokenEstimates, LiveEditorTokenCount } from './EditorTokenEstimate';

export type RegenerationDialogOptions = {
  missingMessages: boolean; error: string; includePreviousSwipes: boolean; setIncludePreviousSwipes: (value: boolean) => void;
  submit: (guidance: string) => Promise<boolean>;
};

export function RegenerationDialog({ disabled, missingMessages, includePreviousSwipes, setIncludePreviousSwipes, error, submit, close }: RegenerationDialogOptions & { disabled: boolean; close: () => void }) {
  useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const estimateId = useId();
  const swipeHelp = useId();
  const fieldLabel = t('regenerate.field');
  const [guidance, setGuidance] = useState('');
  const [attempted, setAttempted] = useState(false);
  useLayoutEffect(() => openModal(dialog.current), []);
  return createPortal(<ModalDialog ref={dialog} className="prompt-peek regeneration-dialog" aria-labelledby={title} onDismiss={close}>
    <EditorTokenEstimates><form className="peek-content" onSubmit={async event => {
      event.preventDefault();
      if (disabled) return;
      setAttempted(true);
      if (await submit(guidance)) close();
    }}>
      <div className="peek-heading"><h2 id={title}>{t('turn_controls.regenerate')}</h2></div>
      <LiveEditorTokenCount id={estimateId} value={guidance} options={{ omitBlank: true }} />
      <textarea rows={5} maxLength={100_000} value={guidance} disabled={disabled || missingMessages}
        aria-label={fieldLabel} aria-describedby={estimateId} placeholder={fieldLabel} onChange={event => setGuidance(event.target.value)} />
      <div className="regeneration-swipes">
        <label className="checkbox">
          <input type="checkbox" checked={includePreviousSwipes} disabled={disabled} aria-describedby={swipeHelp}
            onChange={event => setIncludePreviousSwipes(event.target.checked)} />
          {t('regenerate.include_swipes')}
        </label>
        <small id={swipeHelp} className="muted">{t('regenerate.include_swipes_help')}</small>
      </div>
      {missingMessages && <p className="small muted">{t('regenerate.messages_missing')}</p>}
      {attempted && error && <p role="alert" className="error-banner">{error}</p>}
      <div className="actions">
        <button type="submit" disabled={disabled}>{t('turn_controls.regenerate')}</button>
        <button type="button" className="secondary" onClick={close}>{t('character_import.cancel')}</button>
      </div>
    </form></EditorTokenEstimates>
  </ModalDialog>, document.body);
}
