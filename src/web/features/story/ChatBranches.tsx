import { InlineNotice } from '../../ui/InlineNotice';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ChatSummary } from '../../../shared/library';
import { api, ApiError } from '../../platform/api';
import { useConfirmation } from '../../ui/dialogs/Confirmation';
import { openModal } from '../../ui/dialogs/dialog-focus';
import { ModalDialog } from '../../ui/dialogs/ModalDialog';
import { startDownload } from '../../platform/downloads';
import { Icon } from '../../ui/Icon';
import { ChatCardActivity } from '../../ui/ChatCardActivity';
import { ActionMenu } from '../../ui/controls/ActionMenu';
import { LibrarySearchField } from '../../ui/controls/LibrarySearchField';
import { errorText, locale, message, t, useLocale, type MessageText } from '../../localization/localization';
import { newId } from '../../platform/uuid';
import { chatGroupId } from '../../workspace/chat-selection';
import { TranscriptImport } from '../../workspace/TranscriptImport';

type Fork = { id: string; ordinal: number };
type Edit =
  | { kind: 'rename'; branch: ChatSummary; name: string }
  | { kind: 'copy'; branch: ChatSummary; name: string; through?: string; requestId: string };

const branchName = (branch: ChatSummary) => branch.branchName ?? t('branches.main');

export function ChatBranches({ current, branches, fork, locked, close, open, refresh }: {
  current: ChatSummary; branches: ChatSummary[]; fork?: Fork; locked: boolean; close: () => void;
  open: (id: string) => void; refresh: () => Promise<void>;
}) {
  useLocale();
  const confirmAction = useConfirmation(current.id);
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [search, setSearch] = useState<{ text: string; height?: number }>({ text: '' });
  const [edit, setEdit] = useState<Edit | null>(() => fork ? {
    kind: 'copy', branch: current, name: t('branches.fork_name', { turn: fork.ordinal }), through: fork.id, requestId: newId(),
  } : null);
  const [failure, setFailure] = useState<MessageText>('');
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  useLayoutEffect(() => openModal(dialog.current), []);

  const query = search.text.trim().normalize('NFC').toLowerCase();
  const visible = branches.filter(branch => branchName(branch).normalize('NFC').toLowerCase().includes(query));
  const begin = (next: Edit) => { setFailure(''); setEdit(next); };
  async function perform(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setFailure('');
    try { await action(); }
    catch (error) {
      setFailure(errorText(error, message('app.the_request_failed')));
      if (error instanceof ApiError && error.status === 409) await refresh();
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }
  async function save() {
    if (!edit) return;
    const { id, revision } = edit.branch;
    const route = `/chats/${encodeURIComponent(id)}`;
    if (edit.kind === 'copy') {
      const result = await api<{ id: string }>(`${route}/branches`, 'POST', {
        revision, requestId: edit.requestId, name: edit.name, through: edit.through,
      });
      open(result.id);
      return;
    }
    await api(`${route}/branch`, 'PATCH', { revision, name: edit.name });
    setEdit(null);
    await refresh();
  }
  function confirmDelete(branch: ChatSummary) {
    const { id, revision } = branch;
    confirmAction({
      confirmOnEnter: true,
      title: t('branches.delete_title'),
      message: t('branches.delete_prompt', { name: branchName(branch) }),
      actionLabel: t('branches.delete'),
      onConfirm: () => { void perform(async () => {
        await api(`/chats/${encodeURIComponent(id)}/branch`, 'DELETE', { revision });
        if (!dialog.current) return;
        setEdit(null);
        await refresh();
      }); },
    });
  }
  function dismiss() { if (!inFlight.current) close(); }

  return createPortal(<ModalDialog ref={dialog} className={fork ? 'prompt-peek' : 'catalog-dialog branch-selector'} aria-labelledby={title}
    style={{ height: edit || failure ? undefined : search.height }} onDismiss={dismiss}>
    <div className={fork ? 'peek-content' : 'branch-manager-content'}>
      <header className={fork ? 'peek-heading' : 'catalog-dialog-heading'}>
        <h2 id={title}>{fork ? t('branches.fork_title', { turn: fork.ordinal }) : t('branches.title')}</h2>
        {!fork && <>
          <span className="branch-count">{branches.length}</span>
          <TranscriptImport destination={{ kind: 'branch', groupId: chatGroupId(current), title: current.title }} disabled={pending} created={open}
            renderTrigger={(choose, ref) => <button ref={ref} type="button" className="quiet branch-import" disabled={pending}
              aria-label={t('branches.import')} title={t('branches.import')} onClick={choose}>
              <Icon name="Import" /><span>{t('branches.import')}</span>
            </button>} />
          <span className="branch-divider" />
        </>}
        <button type="button" className={fork ? 'secondary' : 'quiet'} aria-label={t('reasoning.close')} disabled={pending} onClick={dismiss}><Icon name="Close" /></button>
      </header>
      <div className={fork ? undefined : 'branch-manager-controls'}>
        {failure && <InlineNotice message={failure} />}
        {edit && <form onSubmit={event => { event.preventDefault(); void perform(save); }}>
          <label>{t('branches.name')}<input required maxLength={100} disabled={pending} value={edit.name} onChange={event => {
            const name = event.target.value;
            setEdit(edit.kind === 'copy' ? { ...edit, name, requestId: newId() } : { ...edit, name });
          }} /></label>
          <div className="actions">
            <button type="submit" disabled={pending || !edit.name.trim()}>
              {t(edit.kind === 'copy' ? 'branches.create' : 'branches.rename')}
            </button>
            <button type="button" className="secondary" disabled={pending} onClick={() => { if (fork) dismiss(); else setEdit(null); }}>{t('character_import.cancel')}</button>
          </div>
        </form>}
        {!fork && <LibrarySearchField label={t('branches.search')} value={search.text} change={text => {
          // Keep the centered search field still while the filtered list shrinks.
          setSearch({ text, height: text ? search.height ?? dialog.current?.getBoundingClientRect().height : undefined });
        }} />}
      </div>
      {!fork && <div className="branch-manager-results">
        {visible.length === 0 && <p role="status">{t('branches.no_matches')}</p>}
        <BranchList branches={visible} currentId={current.id} pending={pending} open={open} actions={(branch, name) =>
          <ActionMenu label={t('libraries.actions_for', { name })} disabled={pending}>
            <button type="button" className="secondary" role="menuitem" tabIndex={-1} disabled={branch.running}
              onClick={() => begin({ kind: 'rename', branch, name })}><Icon name="EditOutline" />{t('branches.rename')}</button>
            <button type="button" className="secondary" role="menuitem" tabIndex={-1} disabled={branch.running || (locked && branch.id === current.id)}
              onClick={() => begin({ kind: 'copy', branch, name: t('branches.copy_name', { name }).slice(0, 100), requestId: newId() })}><Icon name="CopyOutline" />{t('branches.duplicate')}</button>
            <button type="button" className="secondary" role="menuitem" tabIndex={-1} onClick={() => void perform(async () => {
              startDownload(await api(`/chats/${encodeURIComponent(branch.id)}/export`, 'POST', { revision: branch.revision }));
            })}><Icon name="Upload" />{t('libraries.export_chat_jsonl')}</button>
            <button type="button" className="secondary" role="menuitem" tabIndex={-1} disabled={branch.running || branches.length === 1}
              onClick={() => confirmDelete(branch)}><Icon name="TrashOutline" />{t('branches.delete')}</button>
          </ActionMenu>} />
      </div>}
    </div>
  </ModalDialog>, document.body);
}

function BranchList({ branches, currentId, pending, open, actions }: {
  branches: ChatSummary[];
  currentId: string;
  pending: boolean;
  open: (id: string) => void;
  actions: (branch: ChatSummary, name: string) => React.ReactNode;
}) {
  const language = locale();
  const formats = useMemo(() => ({
    date: new Intl.DateTimeFormat(language, { dateStyle: 'medium' }),
    clock: new Intl.DateTimeFormat(language, { timeStyle: 'short' }),
    exact: new Intl.DateTimeFormat(language, { dateStyle: 'long', timeStyle: 'medium' }),
  }), [language]);
  return <div className="branch-rows">{branches.map(branch => {
    const name = branchName(branch);
    const selected = branch.id === currentId;
    const messageTime = branch.lastMessageAt ? Date.parse(branch.lastMessageAt) : NaN;
    return <article className="chat-card branch-row" key={branch.id}>
      <span className="branch-symbol"><Icon name={selected ? 'Check' : 'GitBranch'} /></span>
      <div className="branch-heading">
        <h2><button type="button" className="chat-card-open" aria-current={selected || undefined}
          disabled={pending} onClick={() => open(branch.id)}>{name}</button></h2>
        {selected && <span className="branch-current">{t('branches.current')}</span>}
      </div>
      <div className="branch-meta">
        <span className="branch-turns">
          <span>{t('counts.turns', { count: branch.turnCount })}</span>
          {branch.running && <span>{t('branches.response_running')}</span>}
        </span>
        {branch.lastMessageAt && Number.isFinite(messageTime) &&
          <ChatCardActivity key={branch.lastMessageAt} timestamp={branch.lastMessageAt} messageTime={messageTime}
            dateFormat={formats.date} details={formats} />}
      </div>
      <div className="chat-card-actions">{actions(branch, name)}</div>
    </article>;
  })}</div>;
}
