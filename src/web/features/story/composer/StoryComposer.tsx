import type { ComposerActions, ComposerSync } from './useComposerActions';
import type { ReactNode } from 'react';
import type { StoryEditor } from './useStoryEditor';
import type { SuggestionDraft } from './useSuggestionDraft';
import type { ComposerShortcuts } from './useComposerShortcuts';
import type { StorySnapshot } from '../../../../shared/transcript';
import type { Appearance } from '../../../../shared/appearance';
import { isIOS, keepComposerKeyboard, type useComposerKeyboard } from './useComposerKeyboard';
import type { useStoryNotices } from './useStoryNotices';
import { generationState } from '../generation/generation-state';
import { ActionMenu } from '../../../ui/controls/ActionMenu';
import { SuggestionPanel } from './Impersonation';
import { stateLabel } from '../../../localization/localization-labels';
import { t, useLocale } from '../../../localization/localization';
import { actionShortcut } from '../../../platform/input/action-shortcuts';
import { Icon } from '../../../ui/Icon';
import { api } from '../../../platform/api';
import { PreparationStatus } from '../generation/PreparationStatus';
import { ComposerNoticePanel } from './ComposerNotices';
import type { ManualTarget } from './ManualTurnDialog';
import { ChatTextarea } from '../../../ui/text/ChatTextarea';

type Props = {
  snapshot: StorySnapshot;
  editor: StoryEditor;
  actions: ComposerActions;
  shortcuts: ComposerShortcuts;
  suggestions: SuggestionDraft;
  composerNotices: ReturnType<typeof useStoryNotices>;
  pictureNotice: ReactNode;
  sync: Pick<ComposerSync, 'commands' | 'drafts'>;
  dataChanged: boolean;
  connectionWarning: boolean;
  appearance: Appearance;
  personaSpeechColor: string;
  characterSpeechColor: string;
  keyboardViewport: ReturnType<typeof useComposerKeyboard>;
  setManualTarget: (target: ManualTarget) => void;
  closePeek: () => void;
};

export function StoryComposer({
  snapshot, editor, actions, shortcuts, suggestions, composerNotices, pictureNotice, sync, dataChanged, connectionWarning,
  appearance, personaSpeechColor, characterSpeechColor, keyboardViewport, setManualTarget, closePeek,
}: Props) {
  useLocale();
  const { composerEdit, composerForm, setEdit, cancelEdit, observeEditHeader, openStoryTool } = editor;
  const { commands: { busy, command }, drafts } = sync;
  const { active, preparing, guidance } = generationState(snapshot);
  const { draft, suggestion, suggestionReads, editSuggestion, setSendableSuggestion } = suggestions;
  const {
    canImpersonate, canSendSuggestion, canWriteManual, canSaveEdit, canSubmit, cancelGenerationAvailable, cancelGeneration,
    send, saveEdit, requestImpersonation, pending, automaticGuidanceEnabled, awaitingSend, continuationTarget,
  } = actions;
  const { mobileKeyboard, macKeyboard, sendTitle, saveEditTitle, handleComposerKeyDown } = shortcuts;
  const hasHiddenNotices = composerNotices.hidden.length > 0;
  const showComposerNotices = t('app.show_composer_notices');

  return <>
    <div className="composer-notices" ref={composerNotices.stack}>
      {pictureNotice}
      {preparing && <PreparationStatus key={preparing.id} preparation={preparing} disabled={busy || dataChanged}
        forSuggestion={active?.kind === 'impersonate' && preparing.generationId === active.id}
        openMemory={() => openStoryTool('memory')}
        stop={() => void command(() => api(preparing.generationId ? `/generations/${preparing.generationId}/cancel` : `/context/jobs/${preparing.id}/cancel`, 'POST', {}))} />}
      {suggestion?.sessionId && <SuggestionPanel retained={suggestionReads} key={snapshot.id + suggestion.sessionId}
        chatId={snapshot.id} attempt={suggestion} generation={active?.id === suggestion.id ? active : undefined}
        showReasoning={appearance.showReasoningDuringGeneration} showUsage={appearance.showTurnTokenUsage} draft={draft}
        speechColor={personaSpeechColor} textScale={appearance.chatTextScale}
        canGenerate={canImpersonate}
        canSend={canSendSuggestion} send={() => void send()} onSendable={setSendableSuggestion}
        canReplace={!composerEdit && drafts.savedRevision !== null && !connectionWarning && !drafts.recovery && !drafts.unconfirmedRequestId}
        replace={editSuggestion} preparing={preparing?.generationId === suggestion.id} actionsBlocked={busy || dataChanged}
        dismiss={() => void command(() => api(`/chats/${snapshot.id}/suggestions/${suggestion.id}/dismiss`, 'POST', {}, AbortSignal.timeout(8000)))}
        stop={cancelGenerationAvailable && active?.id === suggestion.id ? cancelGeneration : undefined}
        retry={requestImpersonation} />}
      {guidance?.status === 'running' && <div className="guidance-progress" role="status">
        <p>{t('guidance.running')}</p>
        <button type="button" className="secondary" disabled={busy || dataChanged} onClick={() => void command(() =>
          api(`/chats/${snapshot.id}/guidance/${guidance.id}/cancel`, 'POST', {}))}>
          <Icon name="Close" />{t('character_import.cancel')}
        </button>
      </div>}
      {composerNotices.visible.map(notice => <ComposerNoticePanel key={notice.id} notice={notice} dismiss={composerNotices.dismiss} />)}
    </div>
    <form ref={composerForm} className={isIOS ? 'composer composer-ios' : 'composer'} data-keyboard-visible={keyboardViewport ? true : undefined}
      onSubmit={event => { event.preventDefault(); if (composerEdit) void saveEdit(); else void send(); }} onMouseDown={keepComposerKeyboard}>
      <div className="composer-surface">
        <div className="composer-actions">
          <ActionMenu placement="composer" focusMode={keyboardViewport ? 'editing' : 'item'} label={t('impersonate.more')}
            triggerRef={composerNotices.trigger} triggerIcon={hasHiddenNotices ? 'ErrorOutline' : undefined}
            triggerDescription={hasHiddenNotices ? showComposerNotices : undefined}
            disabled={!hasHiddenNotices && !composerEdit && !canImpersonate && !canWriteManual} revision={snapshot.revision}>
            {hasHiddenNotices && <button type="button" className="secondary" role="menuitem" tabIndex={-1}
              onClick={event => composerNotices.restore(event.detail === 0)}>
              <Icon name="ErrorOutline" />{showComposerNotices}
            </button>}
            <button type="button" className="secondary" role="menuitem" tabIndex={-1} disabled={!canImpersonate}
              aria-keyshortcuts={mobileKeyboard ? undefined : macKeyboard ? 'Meta+I' : 'Control+I'} onClick={requestImpersonation}>
              {t('impersonate.action')}
              {!mobileKeyboard && <kbd className="composer-action-shortcut" aria-hidden="true">{macKeyboard ? '⌘I' : 'Ctrl+I'}</kbd>}
            </button>
            <button type="button" className="secondary" role="menuitem" tabIndex={-1} disabled={!canWriteManual} aria-haspopup="dialog"
              onClick={() => setManualTarget({ chatId: snapshot.id, revision: snapshot.revision, ...(snapshot.latestTurn && !snapshot.latestTurn.complete
                ? { kind: 'pending', turnId: snapshot.latestTurn.id } : { kind: 'turn' }) })}>
              {t(pending ? 'manual.pending' : 'manual.turn')}
            </button>
          </ActionMenu>
        </div>
        <div className="composer-field">
          {composerEdit && <div className="composer-edit-header" ref={observeEditHeader}>
            <div className="composer-edit-preview">
              <div className="composer-edit-heading">
                <strong>{t('app.editing_message')}</strong>
                {automaticGuidanceEnabled && <div className="composer-edit-guidance">
                  <span aria-live="polite">{t(composerEdit.skipGuidance ? 'app.edit_guidance_skipped' : 'app.edit_guidance_on')}</span>
                  <button type="button" className="text-link" disabled={busy || dataChanged}
                    onClick={() => setEdit(current => current === composerEdit ? { ...current, skipGuidance: !current.skipGuidance } : current)}>
                    {t(composerEdit.skipGuidance ? 'app.edit_guidance_update' : 'app.edit_guidance_skip')}
                  </button>
                </div>}
              </div>
              <span>{composerEdit.original.trim() || t('app.blank')}</span>
            </div>
            <button type="button" className="quiet" disabled={busy} aria-keyshortcuts={actionShortcut('Escape')} onClick={cancelEdit}
              aria-label={t("app.cancel_edit")} title={t("app.cancel_edit")}><Icon name="Close" /></button>
          </div>}
          <ChatTextarea textIdentity={composerEdit ? `${composerEdit.turnId}:${composerEdit.part}` : snapshot.id} autoSize textScale={appearance.chatTextScale}
            speechColor={composerEdit?.part === 'assistant' ? characterSpeechColor : personaSpeechColor}
            keyboardHeight={isIOS ? keyboardViewport?.height : undefined}
            rows={1} id="turn-input" enterKeyHint="enter"
            autoCapitalize="sentences" autoCorrect="on" spellCheck={true}
            aria-label={composerEdit ? t("app.edit_text", { part: stateLabel(composerEdit.part) }) : t("app.your_next_turn")}
            onKeyDown={handleComposerKeyDown}
            placeholder={composerEdit ? undefined : t("app.what_happens_next")} value={composerEdit?.text ?? draft}
            readOnly={composerEdit ? busy : awaitingSend?.chatId === snapshot.id && Boolean(drafts.unconfirmedRequestId)}
            onValueChange={text => {
              if (composerEdit) setEdit({ ...composerEdit, text });
              else { drafts.change(text); closePeek(); }
            }} />
          {composerEdit
            ? <button className="send-turn" aria-label={t('app.save_edit')} title={saveEditTitle} disabled={!canSaveEdit}><Icon name="Check" /></button>
            : <button className="send-turn" aria-label={t(continuationTarget ? 'continue.action' : "app.send")} title={sendTitle} disabled={!canSubmit}>{continuationTarget ? <Icon name="PlayOutline" /> : <span className="send-icon" aria-hidden="true" />}</button>}
        </div>
      </div>
    </form>
  </>;
}
