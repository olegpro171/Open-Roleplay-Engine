import { useId, useLayoutEffect, useRef, useState } from 'react';
import { transcriptPartLimit } from '../../../../shared/library';
import { ModalDialog } from '../../../ui/dialogs/ModalDialog';
import { DialogActions } from '../../../ui/dialogs/DialogActions';
import { openModal } from '../../../ui/dialogs/dialog-focus';
import { useEditorLeaveGuard, useWarnOnEditorLeave } from '../../../ui/editors/EditorLeaveGuard';
import { t, useLocale } from '../../../localization/localization';
import { newId } from '../../../platform/uuid';
import { api } from '../../../platform/api';

export type ManualTarget = { chatId: string; revision: number } & (
  { kind: 'turn' } | { kind: 'pending' | 'variant'; turnId: string }
);

export function ManualTurnDialog({ target, disabled, save, close }: {
  target: ManualTarget;
  disabled: boolean;
  save: (id: string, action: () => Promise<{ revision: number }>) => Promise<boolean>;
  close: () => void;
}) {
  useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [user, setUser] = useState('');
  const [text, setText] = useState('');
  const [select, setSelect] = useState(true);
  const [saving, setSaving] = useState(false);
  const submitted = useRef<{ user: string; text: string; select: boolean; requestId: string } | null>(null);
  useLayoutEffect(() => openModal(dialog.current), []);
  const guard = useEditorLeaveGuard(target.chatId);
  useWarnOnEditorLeave(guard, Boolean(user || text || !select));
  function cancel() {
    if (!saving) guard.leave(close);
  }
  const canSave = !disabled && !saving && Boolean(text.trim());
  async function submit() {
    if (!canSave) return;
    // An acknowledgement can be lost after commit. Keep the captured revision
    // and request identity through a retry, even if live updates have arrived.
    const last = submitted.current;
    const requestId = last && last.user === user && last.text === text && last.select === select ? last.requestId : newId();
    submitted.current = { user, text, select, requestId };
    const base = { requestId, revision: target.revision };
    const path = `/chats/${target.chatId}`;
    const deadline = AbortSignal.timeout(15_000);
    setSaving(true);
    try {
      const success = await save(target.chatId, () => target.kind === 'variant'
        ? api(`${path}/turns/${target.turnId}/variants`, 'POST', { ...base, text, select }, deadline)
        : api(`${path}/manual-turns`, 'POST', { ...base, assistant: text,
          ...(target.kind === 'pending' ? { pendingTurnId: target.turnId } : { user }) }, deadline));
      if (success) close();
    } finally { setSaving(false); }
  }
  return <ModalDialog ref={dialog} className="prompt-peek manual-turn-dialog" aria-labelledby={title}
    onDismiss={cancel}>
    <form className="peek-content" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <div className="peek-heading"><h2 id={title}>{t(target.kind === 'variant' ? 'manual.variant'
        : target.kind === 'pending' ? 'manual.pending' : 'manual.turn')}</h2></div>
      <div className="dialog-scroll">
        {target.kind === 'turn' && <label>{t('manual.user')}
          <textarea rows={3} maxLength={transcriptPartLimit} value={user} disabled={saving} onChange={event => setUser(event.target.value)} />
        </label>}
        <label>{t('manual.response')}
          <textarea rows={8} maxLength={transcriptPartLimit} value={text} disabled={saving} onChange={event => setText(event.target.value)} />
        </label>
        {target.kind === 'variant' && <label className="checkbox">
          <input type="checkbox" checked={select} disabled={saving} onChange={event => setSelect(event.target.checked)} />
          {t('manual.select')}
        </label>}
      </div>
      <DialogActions cancel={<button type="button" className="secondary" disabled={saving} onClick={cancel}>{t('character_import.cancel')}</button>}>
        <button type="submit" disabled={!canSave}>{t('editor_actions.save')}</button>
      </DialogActions>
    </form>
  </ModalDialog>;
}
