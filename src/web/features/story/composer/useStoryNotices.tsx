import type { RefObject } from 'react';
import type { WorkspaceView } from '../../../workspace/navigation';
import type { SessionAccess } from '../../../workspace/sync/useSession';
import type { StoryEditor } from './useStoryEditor';
import type { ComposerActions, ComposerSync } from './useComposerActions';
import type { Appearance } from '../../../../shared/appearance';
import type { RegenerationEditor } from '../generation/useRegenerationDraft';
import { generationState } from '../generation/generation-state';
import { formatMessage, errorText, t, message as msg } from '../../../localization/localization';
import { actionShortcut } from '../../../platform/input/action-shortcuts';
import { Icon } from '../../../ui/Icon';
import { api, datasetChanged } from '../../../platform/api';
import type { StorySnapshot } from '../../../../shared/transcript';
import { useComposerNotices, type ComposerNotice } from './ComposerNotices';
import { ChatTextarea } from '../../../ui/text/ChatTextarea';
import { useEscapeAction } from '../../../workspace/ChatWorkspace';
import type { useAuthorNote } from '../useAuthorNote';
import { useAuthorNoteSaveNotice } from '../AuthorNote';

type Options = {
  editor: StoryEditor;
  actions: ComposerActions;
  authorNote: ReturnType<typeof useAuthorNote>;
  authorNoteOpen: boolean;
  openGuidance: (version: number | null) => void;
  textScale: Appearance['chatTextScale'];
  selectedChat: RefObject<string | null>;
  snapshotRef: RefObject<StorySnapshot | null>;
  chatId: string | null;
  view: WorkspaceView;
  access: SessionAccess;
  sync: Pick<ComposerSync, 'commands' | 'drafts' | 'refresh'> & { connected: boolean; regeneration?: RegenerationEditor };
};

export function useStoryNotices({
  editor, actions, authorNote, authorNoteOpen, openGuidance, textScale, selectedChat, snapshotRef, chatId, view, access, sync,
}: Options) {
  const { snapshot, edit, recoveredEdit, composerEdit, setEdit, cancelEdit, openStoryTool } = editor;
  const { automaticGuidanceEnabled, awaitingSend, continuationTarget } = actions;
  const continuationBlocked = continuationTarget?.continuationBlocked;
  const { session, dataChanged, connectionWarning } = access;
  const { commands: { busy, setFailure }, drafts, connected, regeneration, refresh } = sync;
  const { guidance, learning, active, working, preparation, latest, latestError } = generationState(snapshot);
  const noteSaveNotice = useAuthorNoteSaveNotice(!authorNoteOpen && authorNote.saving, authorNote.error);
  async function dismissGuidanceUpdate(branch: string, operation: string) {
    if (selectedChat.current !== branch || datasetChanged()) return;
    try {
      await api(`/chats/${branch}/guidance/${operation}/dismiss`, 'POST', {}, AbortSignal.timeout(8_000));
      if (selectedChat.current === branch && !datasetChanged()) {
        setFailure(current => current?.kind === 'action' && current.guidanceDismissal === operation ? null : current);
        await refresh({ story: true });
      }
    } catch (error) {
      if (selectedChat.current === branch && snapshotRef.current?.guidance?.id === operation && !datasetChanged()) {
        setFailure({ kind: 'action', guidanceDismissal: operation, message: errorText(error) });
      }
    }
  }
  const notices: ComposerNotice[] = [];
  if (guidance && snapshot && !learning && guidance.status !== 'cancelled' && guidance.status !== 'unchanged') notices.push({
    id: 'guidance', kind: 'outcome', occurrence: guidance.id, role: 'status',
    dismissShared: guidance.status === 'updated' ? () => void dismissGuidanceUpdate(snapshot.id, guidance.id) : undefined,
    message: t(`guidance.${guidance.status}`),
    title: guidance.status !== 'updated' ? t('notice.edit_saved') : undefined,
    tone: guidance.status === 'failed' || guidance.status === 'stale' || guidance.status === 'interrupted' ? 'warning' : 'neutral',
    action: automaticGuidanceEnabled && authorNote.draft?.automaticGuidanceEnabled !== false && guidance.resultVersion !== null && <button type="button" className="text-link" onClick={() => {
      openGuidance(guidance.resultVersion);
    }}>{t('guidance.view')}<Icon name="ArrowShortForward" /></button>,
  });
  if (recoveredEdit) notices.push({
    tone: 'neutral', title: t('app.unsaved_turn_edit'), id: 'turn-edit', occurrence: `${recoveredEdit.turnId}:${recoveredEdit.part}`, role: 'alert', kind: 'warning', message: t('app.the_edited_turn_was_removed_or_replaced'),
    detail: messageId => <>
      <ChatTextarea textScale={textScale}
        aria-label={t('app.unsaved_turn_edit')} aria-describedby={messageId}
        value={recoveredEdit.text} onValueChange={text => setEdit({ ...recoveredEdit, text })} />
      <button type="button" className="secondary" aria-keyshortcuts={busy ? undefined : actionShortcut('Escape')}
        onClick={cancelEdit}>{t('app.close_edit')}</button>
    </>,
  });
  if (!working && preparation?.generationId === null && preparation.error && ['failed', 'interrupted'].includes(preparation.status)) notices.push({
    id: 'preparation', occurrence: preparation.id, role: 'status', kind: 'outcome',
    title: t('app.memory_preparation_stopped'),
    message: formatMessage(preparation.errorMessage ?? preparation.error),
    action: <button type="button" className="text-link" onClick={() => openStoryTool('memory')}>{t('app.inspect_memory')}<Icon name="ArrowShortForward" /></button>,
  });
  if (!active && latest?.kind === 'regeneration' && (latest.status === 'failed' || latest.status === 'interrupted')) notices.push({
    title: t('notice.regeneration'), id: 'regeneration', occurrence: latest.id, role: 'status', kind: 'outcome',
    message: formatMessage(latestError ?? msg('app.regeneration_did_not_finish_try_again')),
  });
  if (drafts.recovery) notices.push({
    tone: 'neutral', title: t('notice.draft_recovery'), id: 'draft-review', occurrence: drafts.recovery.occurrence, role: 'alert', kind: 'warning',
    message: t(drafts.recovery.reason === 'send' ? 'composer_draft.edited_after_send' : 'app.this_browser_draft_predates_a_backup_import'),
    action: <button type="button" onClick={drafts.review}>{t('app.use_recovered_draft')}</button>,
  });
  if (drafts.storage === 'failed') notices.push({ title: t('notice.draft_storage'), id: 'draft-storage', role: 'alert', kind: 'warning', message: t('app.draft_could_not_be_saved_in_this') });
  if (awaitingSend && awaitingSend.chatId === snapshot?.id) {
    if (awaitingSend.showNotice) notices.push({ id: 'awaiting-send', role: 'status', kind: 'progress', message: t('composer_draft.waiting') });
  } else if (drafts.unconfirmedRequestId && !drafts.recovery) {
    notices.push({ id: 'unconfirmed-send', occurrence: drafts.unconfirmedRequestId, role: 'status', kind: 'warning', message: t('composer_draft.retry_unconfirmed') });
  }
  if (regeneration?.warning) notices.push({
    id: 'regeneration-draft', role: 'alert', kind: 'warning', title: t('turn_controls.regenerate'), message: t('regenerate.sync_failed'),
  });
  if (drafts.syncError && !connectionWarning) notices.push({
    id: 'draft-sync', role: 'alert', kind: 'warning', title: t('composer_draft.sync_failed'), message: t('notice.draft_sync_detail'),
    action: <button type="button" onClick={drafts.retry}>{t('composer_draft.retry_sync')}</button>,
  });
  if (!authorNoteOpen && noteSaveNotice) notices.push({
    ...noteSaveNotice, role: noteSaveNotice.tone === 'error' ? 'alert' : 'status',
    ...(noteSaveNotice.tone === 'error'
      ? { kind: 'warning', id: 'author-note-save' } as const
      : { kind: 'progress', id: 'author-note-delay' } as const),
    action: noteSaveNotice.tone === 'error' && <button type="button" className="secondary" disabled={authorNote.saving || working || busy || dataChanged}
      onClick={() => void authorNote.editor.retry()}>{t('settings.retry')}</button>,
  });
  if (!authorNoteOpen && authorNote.storageError && authorNote.pending) notices.push({
    title: t('notice.guidance_storage'), id: 'author-note-storage', tone: 'error', role: 'alert', kind: 'warning', message: t('author_note.storage_failed'),
  });
  if (!composerEdit && continuationBlocked) notices.push({
    id: 'continuation', occurrence: `${continuationTarget.id}:${continuationBlocked.key}`, role: 'status', kind: 'warning', message: formatMessage(continuationBlocked),
  });
  // Clear collapsed conditions only on confirmed recovery. A draft read may
  // still be loading, or a pending note may be replaying its saved edits.
  const noticeBranch = session?.authenticated && snapshot?.id === chatId ? chatId : null;
  const composerNotices = useComposerNotices(noticeBranch, notices, connected, {
    'turn-edit': !edit,
    'unconfirmed-send': !drafts.unconfirmedRequestId,
    'draft-review': drafts.savedRevision !== null && !drafts.recovery,
    continuation: !snapshot?.latestTurn?.continuationBlocked,
    'draft-storage': drafts.storage === 'saved',
    'regeneration-draft': !regeneration?.unsaved,
    'draft-sync': drafts.savedRevision !== null && !drafts.syncError,
    'author-note-save': !authorNote.pending,
    'author-note-storage': !authorNote.pending,
  });
  useEscapeAction(view === 'story' && edit && !busy && !composerNotices.hidden.includes('turn-edit') ? cancelEdit : undefined, true);
  return composerNotices;
}
