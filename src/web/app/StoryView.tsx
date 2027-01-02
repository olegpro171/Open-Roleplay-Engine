import type { StorySnapshot } from '../../shared/transcript';
import type { WorkspaceLibrary } from '../../shared/library';
import type { SessionAccess } from '../workspace/sync/useSession';
import type { WorkspaceSync } from './useWorkspaceSync';
import type { StoryEditor } from '../features/story/composer/useStoryEditor';
import type { PageRequest } from '../workspace/sync/story-read-coordinator';
import type { Appearance } from '../../shared/appearance';
import { type ReactNode, useRef } from 'react';
import type { StoryDialogState } from './StoryDialogs';
import type { StoryComposerState } from './useStoryComposer';
import { StoryComposer } from '../features/story/composer/StoryComposer';
import { keepComposerKeyboard, type useComposerKeyboard } from '../features/story/composer/useComposerKeyboard';
import { TranscriptTurns } from '../features/story/transcript/TranscriptTurns';
import { generationState } from '../features/story/generation/generation-state';
import type { useStoryLocations } from './useStoryLocations';
import { storyShortcutProps, useStoryCommands } from '../platform/input/story-shortcuts';
import { t, message as msg, useLocale } from '../localization/localization';
import { Icon, type IconName } from '../ui/Icon';
import { TranscriptNotices } from '../features/story/generation/PreparationStatus';
import { ConditionWarning, WarningDetails } from '../ui/dialogs/WarningDialog';
import type { useTranscriptScroll } from '../features/story/transcript/useTranscriptScroll';
import { TranscriptScrollBoundary } from '../features/story/transcript/TranscriptScrollBoundary';
import { ChatWorkspace } from '../workspace/ChatWorkspace';

type Props = {
  snapshot: StorySnapshot;
  chatId: string | null;
  library: WorkspaceLibrary;
  sidebar: ReactNode;
  storySidebarVisible: boolean;
  appearance: Appearance;
  access: SessionAccess;
  sync: WorkspaceSync;
  editor: StoryEditor;
  dialogs: StoryDialogState;
  locations: ReturnType<typeof useStoryLocations>;
  composer: StoryComposerState;
  authorNotePending: boolean;
  scroll: ReturnType<typeof useTranscriptScroll>;
  loadingPage: PageRequest | null;
  keyboardViewport: ReturnType<typeof useComposerKeyboard>;
  closeChat: (returnFocus?: HTMLElement) => void;
  closePeek: () => void;
};

export function StoryView({
  snapshot, chatId, library, sidebar, storySidebarVisible, appearance, access, sync, editor, dialogs, locations,
  composer, authorNotePending, scroll, loadingPage, keyboardViewport, closeChat, closePeek,
}: Props) {
  useLocale();
  const { dataChanged, connectionWarning } = access;
  const { commands: { command, branchCommand, busy }, pageError, regeneration } = sync;
  const { edit, composerEdit, openStoryTool } = editor;
  const { setManualTarget, setBranchDialog, openGuidance } = dialogs;
  const { moveTranscript, jumpTarget, locatedTurn, openPins } = locations;
  const { actions, shortcuts, suggestions, composerNotices } = composer;
  const { hasSuggestionPanel } = suggestions;
  const { active, working } = generationState(snapshot);
  const { transcript, awayFromLatest, captureScroll, restoreScroll } = scroll;
  const pageLoading = Boolean(loadingPage);
  const transcriptFrame = useRef<HTMLDivElement>(null);
  const { memoryStale, impersonateMemoryStale, canWriteManual, canGenerateOpening, generateOpening, cancelGenerationAvailable, cancelGeneration } = actions;
  const { isSendKey } = shortcuts;
  const chatActions = {
    close: busy ? undefined : closeChat,
    settings: () => openStoryTool('settings'),
    memory: () => openStoryTool('memory'),
    search: snapshot.id === chatId && !busy && !dataChanged ? locations.openSearch : undefined,
    branches: () => setBranchDialog({}),
    pins: openPins,
    guidance: () => openGuidance(null),
    inspector: () => openStoryTool('request'),
  };
  useStoryCommands(true, chatActions, 'details');

  const selectedCharacter = library.characters.find(character => character.id === snapshot.settings.characterId);
  const selectedPersona = library.personas.find(persona => persona.id === snapshot.settings.personaId);
  const personaSpeechColor = selectedPersona?.speechColor ?? appearance.personaSpeechColor ?? 'var(--speech-persona)';
  const characterSpeechColor = selectedCharacter?.speechColor ?? appearance.characterSpeechColor ?? 'var(--speech-character)';

  function navigationButton(action: keyof typeof chatActions, icon: IconName, label: string, options?: { dialog?: boolean; accessibleName?: string }) {
    const run = chatActions[action];
    return <button type="button" {...storyShortcutProps(action)} className="quiet chat-navigation-action"
      aria-label={options?.accessibleName} aria-haspopup={options?.dialog ? 'dialog' : undefined}
      disabled={!run} onClick={event => run?.(event.currentTarget)}><Icon name={icon} />{label}</button>;
  }
  const diagnostics = snapshot.promptDiagnostics?.length;
  const navigation = <>
    {navigationButton('close', 'Close', t('story_home.close_chat'))}
    {navigationButton('settings', 'Settings', t('app.chat_settings_2', { value: diagnostics ? ` (${diagnostics})` : '' }), { accessibleName: t('app.chat_settings') })}
    {navigationButton('search', 'Search', t('search.title'), { dialog: true })}
    {navigationButton('memory', 'List', t('app.inspect_memory'))}
    {navigationButton('branches', 'GitBranch', t('branches.title'), { dialog: true })}
    {navigationButton('pins', 'BookmarkOutline', t('pins.title'), { dialog: true })}
    {navigationButton('guidance', 'TagOutline', t('guidance.dialog_title'))}
    {navigationButton('inspector', 'Code', t('app.request_inspector'))}
  </>;

  function historyControl(direction: 'older' | 'newer') {
    return <div className="history-page-control" data-history-direction={direction}>
      <button type="button" className="secondary" disabled={pageLoading || Boolean(edit)} onClick={() => void moveTranscript(direction)}>
        {pageLoading ? t('app.loading_history') : t(direction === 'older' ? 'app.load_older_turns' : 'app.load_newer_turns')}
      </button>
    </div>;
  }
  const reviewMemory = () => <button type="button" className="secondary" onClick={chatActions.memory}>{t('app.inspect_memory')}</button>;

  return <ChatWorkspace chatTitle={snapshot.settings.title} sidebar={sidebar} storySidebarVisible={storySidebarVisible}
    dismissDetails={jumpTarget?.chatId === snapshot.id} actions={navigation}>
    <TranscriptScrollBoundary label={t("app.conversation")} snapshot={snapshot} editing={Boolean(composerEdit)}
      regenerationId={active?.kind === 'regeneration' && !snapshot.page.hasNewer ? active.id : null}
      transcript={transcript} keyboardViewportHeight={keyboardViewport?.height}
      captureScroll={captureScroll} restoreScroll={restoreScroll}>
      {pageError && <ConditionWarning message={pageError} />}
      <div className="transcript-frame" ref={transcriptFrame}>
        <div className="transcript" ref={transcript}>
          {snapshot.page.hasOlder && historyControl('older')}
          {snapshot.totalTurns === 0 && <EmptyTranscript connected={Boolean(snapshot.connection)}
            canGenerate={canGenerateOpening} generate={() => void generateOpening()} openSettings={() => openStoryTool('settings')} />}
          <TranscriptTurns snapshot={snapshot} appearance={appearance} transcriptFrame={transcriptFrame} attach={composer.pictures.attach}
            characterName={selectedCharacter?.name} personaName={selectedPersona?.name}
            characterSpeechColor={characterSpeechColor} personaSpeechColor={personaSpeechColor}
            locatedTurn={locatedTurn} editing={Boolean(edit)} locked={working || busy} dataChanged={dataChanged}
            authorNotePending={authorNotePending} hasSuggestionPanel={hasSuggestionPanel} regeneration={regeneration}
            isSendKey={isSendKey} cancel={cancelGenerationAvailable ? cancelGeneration : undefined}
            command={command} branchCommand={branchCommand} fork={setBranchDialog} edit={locations.editTurn}
            write={canWriteManual ? setManualTarget : undefined} />
          {snapshot.page.hasNewer && historyControl('newer')}
        </div>
        {(snapshot.memory.refusalCount > 0 || memoryStale || impersonateMemoryStale) && <TranscriptNotices transcript={transcript} hasOlderTurns={snapshot.page.hasOlder}>
          {snapshot.memory.refusalCount > 0 ? <WarningDetails label={t('refusals.review')} message={msg('refusals.notice', { count: snapshot.memory.refusalCount })}
            actions={reviewMemory} />
            : <WarningDetails label={t("app.memory_needs_review")} message={msg("app.archived_history_changed_repair_the_affected_summaries")}
              actions={reviewMemory} />}
        </TranscriptNotices>}
        {(awayFromLatest || snapshot.page.hasNewer) && <button className="latest-turn secondary"
          aria-label={t("app.latest_turn")} disabled={snapshot.page.hasNewer && (loadingPage?.kind === 'latest' || dataChanged)}
          onMouseDown={keepComposerKeyboard} onClick={() => void moveTranscript('latest')}>
          <span>{t("app.latest_turn")}</span><Icon name="ArrowShortBottom" />
        </button>}
      </div>
      <StoryComposer snapshot={snapshot} editor={editor} actions={actions} shortcuts={shortcuts} suggestions={suggestions}
        composerNotices={composerNotices} pictureNotice={composer.pictures.notice} sync={sync} dataChanged={dataChanged} connectionWarning={Boolean(connectionWarning)}
        appearance={appearance} personaSpeechColor={personaSpeechColor} characterSpeechColor={characterSpeechColor}
        keyboardViewport={keyboardViewport} setManualTarget={setManualTarget} closePeek={closePeek} />
    </TranscriptScrollBoundary>
  </ChatWorkspace>;
}

const openingActionSlot = '{{action}}';

function EmptyTranscript({ connected, canGenerate, generate, openSettings }: {
  connected: boolean; canGenerate: boolean; generate: () => void; openSettings: () => void;
}) {
  useLocale();
  const [before, after] = t('app.empty_conversation', { action: openingActionSlot }).split(openingActionSlot);
  return <div className="empty-transcript">
    {connected ? <p className="muted">{before}<button type="button" className="text-link" disabled={!canGenerate} onClick={generate}>
      {t('opening.action')}
    </button>{after}</p> : <>
      <p className="muted">{t('app.empty_conversation_needs_connection')}</p>
      <button type="button" className="text-link" onClick={openSettings}>{t('app.open_chat_settings')}</button>
    </>}
  </div>;
}
