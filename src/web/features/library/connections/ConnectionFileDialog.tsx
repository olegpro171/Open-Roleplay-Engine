import { Icon } from '../../../ui/Icon';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { connectionFileMaxBytes } from '../../../../shared/connection-files';
import { filePasswordMaxLength } from '../../../../shared/protected-files';
import { api } from '../../../platform/api';
import { startDownload } from '../../../platform/downloads';
import { openModal } from '../../../ui/dialogs/dialog-focus';
import { ModalDialog } from '../../../ui/dialogs/ModalDialog';
import { WarningDialog } from '../../../ui/dialogs/WarningDialog';
import { errorText, LocalizedError, message, t, useLocale, useTextState } from '../../../localization/localization';

export type ConnectionFileAction =
  | { kind: 'export'; id: string; name: string; chatgpt: boolean }
  | { kind: 'import'; file: File; revision: number };

export function ConnectionFileDialog({ desktop, action, cancel, complete }: {
  desktop: boolean;
  action: ConnectionFileAction;
  cancel: () => void;
  complete: (kind: ConnectionFileAction['kind']) => void;
}) {
  useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId(), description = useId();
  const [password, setPassword] = useState('');
  const [includeApiKey, setIncludeApiKey] = useState(false);
  const [warnAboutKey, setWarnAboutKey] = useState(false);
  const keyOption = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useTextState('');
  const feedback = useRef<HTMLDivElement>(null);
  const pending = useRef(false), mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    const closeModal = openModal(dialog.current);
    return () => {
      mounted.current = false;
      closeModal?.();
    };
  }, []);
  useLayoutEffect(() => {
    feedback.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);
  const exporting = action.kind === 'export';
  async function submit() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true); setError('');
    try {
      if (action.kind === 'export') {
        const prepared = await api<unknown>(`/library/connections/${encodeURIComponent(action.id)}/export`, 'POST', { password, includeApiKey: desktop && includeApiKey });
        if (!mounted.current) return;
        startDownload(prepared);
      } else {
        if (action.file.size > connectionFileMaxBytes) throw new LocalizedError(message('connection_files.too_large'));
        const bytes = new Uint8Array(await action.file.arrayBuffer());
        if (!mounted.current) return;
        let binary = '';
        for (const byte of bytes) binary += String.fromCharCode(byte);
        // Keep this captured revision on retries: an uncertain first save must
        // never create another copy after an acknowledgement is lost.
        await api('/library/connections/import', 'POST', { revision: action.revision, password, base64: btoa(binary) });
      }
      if (mounted.current) complete(action.kind);
    } catch (failure) {
      if (mounted.current) setError(errorText(failure, message(exporting ? 'connection_files.export_failed' : 'connection_files.import_failed')));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return createPortal(<ModalDialog ref={dialog} className="confirmation-dialog backup-file-dialog backup-operation-dialog backup-form-dialog" aria-labelledby={title} aria-describedby={description}
    onDismiss={() => { if (!pending.current) cancel(); }}>
    <h2 id={title}><Icon name={exporting ? 'SaveOutline' : 'Import'} />{t(exporting ? 'connection_files.export_title' : 'connection_files.import_title')}</h2>
    <form onSubmit={event => { event.preventDefault(); void submit(); }}>
      <div className="backup-form-body">
        <small id={description} className="muted">{t(exporting ? 'connection_files.export_help' : 'connection_files.import_help')}</small>
        <strong className={exporting ? 'small' : 'connection-filename'} dir="auto">{action.kind === 'import' ? action.file.name : action.name}</strong>
        <label>{t(exporting ? 'connection_files.export_password' : 'connection_files.import_password')}
          <input type="password" autoComplete={exporting ? 'new-password' : 'off'} maxLength={filePasswordMaxLength} value={password} disabled={busy} aria-describedby={description} onChange={event => setPassword(event.target.value)} />
        </label>
        {error && <div ref={feedback} role="alert" className="small">{error}</div>}
        {exporting && !action.chatgpt && desktop && <label className="checkbox"><input ref={keyOption} type="checkbox" checked={includeApiKey} disabled={busy} onChange={event => {
          setIncludeApiKey(event.target.checked);
          setWarnAboutKey(event.target.checked);
        }} />{t('connection_files.include_key')}</label>}
      </div>
      {warnAboutKey && <WarningDialog message={message('connection_files.key_warning')} returnFocus={keyOption.current}
        close={() => setWarnAboutKey(false)} />}
      {busy && <small role="status" className="muted">{t('connection_files.working')}</small>}
      <div className="actions">
        <button type="button" className="secondary" disabled={busy} onClick={cancel}>{t('character_import.cancel')}</button>
        <button type="submit" disabled={busy}>{t(exporting ? 'application_settings.save_backup_file' : 'application_settings.import_backup_file')}</button>
      </div>
    </form>
  </ModalDialog>, document.body);
}
