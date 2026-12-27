import { memo, type RefObject } from 'react';
import type { StoryGeneration, StorySnapshot, TranscriptTurn } from '../../../../shared/transcript';
import type { Appearance } from '../../../../shared/appearance';
import type { WorkspaceCommands } from '../../../workspace/sync/useWorkspaceCommands';
import type { RegenerationEditor } from '../generation/useRegenerationDraft';
import { generationState } from '../generation/generation-state';
import type { TurnHit } from './useTranscriptPaging';
import { InlineNotice } from '../../../ui/InlineNotice';
import { TurnUsage } from './TurnUsage';
import { saveTurnPin } from '../PinnedTurns';
import { formatMessage, t, message as msg, useLocale } from '../../../localization/localization';
import { newId } from '../../../platform/uuid';
import { Icon } from '../../../ui/Icon';
import { useMemoryCleanup } from '../../../workspace/context/MemoryCleanupReview';
import { api } from '../../../platform/api';
import { hasPromptMarker } from '../../../../shared/library';
import { appendContinuation, trimBoundaryNewlines } from '../../../../shared/text';
import { regenerateResponse, usePreviousSwipesPreference } from '../generation/regenerate-response';
import { TurnControls } from './TurnControls';
import { isManualVariant } from '../../../../shared/manual-turns';
import type { ManualTarget } from '../composer/ManualTurnDialog';
import { GenerationProgress, ReasoningPreview } from './Reasoning';
import { ChatMessage } from '../../../ui/text/ChatMessage';
import { ChatMarkdown } from '../../../ui/text/ChatMarkdown';
import { turnPicturesPath, type AttachPictures } from './useTurnPictures';

type Props = Pick<WorkspaceCommands, 'command' | 'branchCommand'> & {
  snapshot: StorySnapshot;
  appearance: Appearance;
  transcriptFrame: RefObject<HTMLDivElement | null>;
  characterName?: string;
  personaName?: string;
  characterSpeechColor: string;
  personaSpeechColor: string;
  locatedTurn: TurnHit | null;
  editing: boolean;
  locked: boolean;
  attach?: AttachPictures;
  dataChanged: boolean;
  authorNotePending: boolean;
  hasSuggestionPanel: boolean;
  regeneration?: RegenerationEditor;
  isSendKey: (event: KeyboardEvent) => boolean;
  cancel?: () => void;
  fork: (target: { through: { id: string; ordinal: number } }) => void;
  edit: (story: StorySnapshot, turn: TranscriptTurn, part: 'user' | 'assistant') => void;
  write?: (target: ManualTarget) => void;
};

// Keep draft keystrokes and input estimates out of the saved transcript. All
// inputs, including action handlers, participate in React's normal prop check.
export const TranscriptTurns = memo(function TranscriptTurns(props: Props) {
  useLocale();
  const { snapshot, command } = props;
  const reviewMemoryCleanup = useMemoryCleanup(command, snapshot.id);
  const swipePreference = usePreviousSwipesPreference();
  const generations = new Map(snapshot.page.generations.map(generation => [generation.id, generation]));
  const state = generationState(snapshot);
  const summariesEnabled = hasPromptMarker(snapshot.sources.prompt, 'summary');

  function remove(turn: TranscriptTurn) {
    const path = `/chats/${snapshot.id}/turns/${turn.id}`;
    const revision = snapshot.revision;
    void reviewMemoryCleanup({
      path: `${path}/deletion-impact`, body: { revision }, alwaysConfirm: true,
      showRestoredTurns: false,
      copy: {
        confirmOnEnter: true, title: msg('app.delete_turn', { ordinal: turn.ordinal }),
        preview: <TurnPreview turn={turn} transcript={props} />, actionLabel: msg('app.delete_turn_2'),
        message: msg(snapshot.settings.lorebookId ? 'app.delete_turn_with_lore' : 'app.delete_this_entire_turn_including_its_saved'),
      },
      commit: memoryImpactToken => api(path, 'DELETE', { revision, memoryImpactToken }),
    });
  }

  return snapshot.page.turns.map(turn => {
    const variant = turn.variants?.find(item => item.id === turn.assistant.variantId);
    const selected = variant?.generationId ? generations.get(variant.generationId) : undefined;
    return <StoryTurn key={turn.id} turn={turn} selectedGeneration={selected} state={state}
      summariesEnabled={summariesEnabled} transcript={props} remove={() => remove(turn)} swipePreference={swipePreference} />;
  });
});

function TurnPreview({ turn, transcript }: { turn: TranscriptTurn; transcript: Props }) {
  const { snapshot, personaName, characterName } = transcript;
  const input = turn.user.text.trim();
  const text = (input || turn.assistant.text.trim()).replace(/\s+/gu, ' ');
  if (!text) return <p className="turn-preview">{t(turn.complete ? 'app.blank' : 'interface.pending')}</p>;
  const name = input ? personaName ?? snapshot.sources.persona?.name ?? t('app.you')
    : characterName ?? snapshot.sources.character?.name ?? t('app.character');
  const excerpt = Array.from(text.slice(0, 200)).slice(0, 100).join('');
  return <p className="turn-preview"><strong>{name}</strong> {excerpt}{text.length > excerpt.length && '…'}</p>;
}

function StoryTurn({ turn, selectedGeneration, state, summariesEnabled, transcript, remove, swipePreference }: {
  turn: TranscriptTurn;
  selectedGeneration?: StoryGeneration;
  state: ReturnType<typeof generationState>;
  summariesEnabled: boolean;
  transcript: Props;
  remove: () => void;
  swipePreference: ReturnType<typeof usePreviousSwipesPreference>;
}) {
  const {
    snapshot, appearance, transcriptFrame, characterName, personaName, characterSpeechColor, personaSpeechColor,
    locatedTurn, editing, locked, dataChanged, authorNotePending, hasSuggestionPanel, regeneration, isSendKey,
    cancel, command, branchCommand, fork, edit, write,
  } = transcript;
  const { latest, active, preparing, latestError } = state;
  const characterSpeaker = appearance.showSpeakerNames ? characterName ?? snapshot.sources.character?.name ?? t('app.character') : null;
  const personaSpeaker = appearance.showSpeakerNames ? personaName ?? snapshot.sources.persona?.name ?? t('app.you') : null;
  const generating = active?.turnId === turn.id;
  const continuing = generating && active.kind === 'continuation';
  const pendingAttempt = !turn.complete && latest?.turnId === turn.id ? latest : undefined;
  const pendingFailure = pendingAttempt?.status === 'failed' || pendingAttempt?.status === 'interrupted';
  const pendingStatus = !turn.complete && !generating && (pendingAttempt?.status === 'cancelled'
    ? t('app.generation_cancelled')
    : formatMessage(pendingAttempt && latestError) || t('app.awaiting_response'));
  const responseText = generating ? active.partialText : pendingAttempt?.partialText ?? '';
  const visibleResponse = trimBoundaryNewlines(responseText);
  const streamedAddition = continuing && visibleResponse.trim() ? visibleResponse : '';
  const continuationError = latest?.turnId === turn.id && latest.kind === 'continuation'
    && (latest.status === 'failed' || latest.status === 'interrupted')
    ? formatMessage(latestError ?? msg('continue.failed')) : '';
  const usageGeneration = appearance.showTurnTokenUsage && turn.complete && !generating ? selectedGeneration : undefined;
  const reasoningGeneration = generating ? active : pendingAttempt ?? selectedGeneration;
  const reasoning = reasoningGeneration?.reasoningText?.trim() ? {
    text: reasoningGeneration.reasoningText, live: generating, chatId: snapshot.id,
    generationId: reasoningGeneration.id, length: reasoningGeneration.reasoningLength ?? 0,
  } : null;
  const showLiveReasoning = appearance.showReasoningDuringGeneration && reasoning && generating && !(continuing ? streamedAddition : responseText);
  const progress = generating && <GenerationProgress
    preparing={preparing?.generationId === active.id} phase={active.phase} />;
  const inputVisible = !((turn.complete || turn.ordinal === 1) && turn.user.text === '' && turn.user.revision === 0);
  const match = locatedTurn?.id === turn.id && locatedTurn.partRevision === turn[locatedTurn.part].revision
    && turn[locatedTurn.part].text.slice(locatedTurn.start, locatedTurn.end) === locatedTurn.match ? locatedTurn : null;

  const picturePath = '/api' + turnPicturesPath(snapshot.id, turn.id);
  const replyPictures = { picturePath, variantId: turn.assistant.variantId };
  const attach = transcript.attach;
  const target = { turnId: turn.id, ordinal: turn.ordinal, revision: snapshot.revision };
  const attachInput = attach && (turn.user.text || turn.user.revision) ? (files: File[]) =>
    attach({ ...target, part: 'user', partRevision: turn.user.revision, variantId: null }, files) : undefined;
  const variantId = turn.assistant.variantId;
  const attachResponse = attach && turn.complete && variantId ? (files: File[]) =>
    attach({ ...target, part: 'assistant', partRevision: turn.assistant.revision, variantId }, files) : undefined;
  return <article className="turn" data-turn-id={turn.id} aria-label={t('app.turn', { ordinal: turn.ordinal })}>
    <div className="turn-heading">
      <span className="turn-number">
        {turn.pinned && <span className="turn-pinned" title={t('pins.pinned')}><Icon name="Bookmark" /><span className="sr-only">{t('pins.pinned')}</span></span>}
        {t('app.turn_2', { ordinal: turn.ordinal, value: turn.complete ? summariesEnabled && turn.archived ? t('interface.archived') : '' : t('interface.pending') })}
        {!generating && isManualVariant(turn.assistant.variantId) && <span>{t('manual.label')}</span>}
      </span>
      {usageGeneration && <TurnUsage usage={usageGeneration.usage}
        title={t(usageGeneration.kind === 'continuation' ? 'continue.usage' : 'app.provider_reported_counts_for_the_saved_response')} />}
    </div>
    {inputVisible && <ChatMessage role="user" speaker={personaSpeaker} dropFiles={attachInput}>
      <div className="prose">
        {turn.user.text ? <ChatMarkdown picturePath={picturePath} textScale={appearance.chatTextScale} text={turn.user.text}
          match={match?.part === 'user' ? match : undefined} speechColor={personaSpeechColor} /> : <span className="muted blank">{t('app.blank')}</span>}
      </div>
    </ChatMessage>}
    <ChatMessage role="assistant" speaker={characterSpeaker} dropFiles={attachResponse}>
      {showLiveReasoning && !continuing && <ReasoningPreview text={reasoning.text} />}
      <div className="prose">
        {match?.part === 'assistant' && generating && !continuing &&
          <ChatMarkdown {...replyPictures} textScale={appearance.chatTextScale} text={turn.assistant.text} match={match} speechColor={characterSpeechColor} />}
        {continuing
          ? <><ChatMarkdown {...replyPictures} textScale={appearance.chatTextScale} text={streamedAddition ? appendContinuation(turn.assistant.text, streamedAddition) : turn.assistant.text}
              match={match?.part === 'assistant' ? match : undefined} speechColor={characterSpeechColor} streaming={Boolean(streamedAddition)} />
            {!streamedAddition && <div className="continuation-progress">
              {showLiveReasoning && <ReasoningPreview text={reasoning.text} />}
              {progress}
            </div>}</>
          : !turn.complete || generating
            ? visibleResponse
              ? <ChatMarkdown textScale={appearance.chatTextScale} text={visibleResponse} speechColor={characterSpeechColor} streaming={generating} />
              : <>{!pendingFailure && pendingStatus && <span className="muted" role="status">{pendingStatus}</span>}{progress}</>
            : turn.assistant.text ? <ChatMarkdown {...replyPictures} textScale={appearance.chatTextScale} text={turn.assistant.text}
                match={match?.part === 'assistant' ? match : undefined} speechColor={characterSpeechColor} /> : <span className="muted blank">{t('app.blank')}</span>}
      </div>
      {pendingFailure && !generating && <InlineNotice role="status" title={t('notice.reply')} message={latestError} />}
      {!pendingFailure && visibleResponse && pendingStatus && <div className="muted small" role="status">{pendingStatus}</div>}
      {!editing && continuationError && <InlineNotice role="status" title={t('notice.continuation')} message={continuationError} />}
    </ChatMessage>
    <TurnControls latest={turn.id === snapshot.latestTurn?.id} turn={turn} revision={snapshot.revision} transcriptFrame={transcriptFrame} locked={locked} editing={editing} inputVisible={inputVisible} reasoning={reasoning}
      attachInput={attachInput} attachResponse={attachResponse}
      regenerateShortcut={hasSuggestionPanel ? undefined : 'regenerate'} continuing={continuing}
      pin={turn.complete ? {
        disabled: dataChanged || snapshot.memory.awaitingReview,
        toggle: () => void branchCommand(snapshot.id, () => saveTurnPin(snapshot.id, turn.id, snapshot.revision, !turn.pinned)),
      } : undefined}
      fork={turn.complete ? { disabled: authorNotePending, open: () => fork({ through: { id: turn.id, ordinal: turn.ordinal } }) } : undefined}
      action={generating
        ? { kind: 'cancel', disabled: !cancel, run: () => cancel?.() }
        : turn.id === snapshot.latestTurn?.id && (snapshot.connection || !turn.complete)
          ? {
            kind: 'regenerate', disabled: !snapshot.connection || locked || authorNotePending || editing,
            run: () => void command(() => turn.complete ? regenerateResponse(snapshot.id, turn.id, snapshot.revision, false)
              : api(`/chats/${snapshot.id}/retry`, 'POST', { revision: snapshot.revision, requestId: newId() })),
            options: turn.complete && regeneration ? { editor: regeneration, isSendKey, ...swipePreference, missingMessages: !hasPromptMarker(snapshot.sources.prompt, 'messages'),
              submit: guidance => command(() => regenerateResponse(snapshot.id, turn.id, snapshot.revision, swipePreference.includePreviousSwipes, guidance)),
            } : undefined,
          }
          : null}
      select={id => branchCommand(snapshot.id, () => api(`/chats/${snapshot.id}/turns/${turn.id}/variants/${id}/select`, 'POST', { revision: snapshot.revision }))}
      write={write ? () => write({ chatId: snapshot.id, revision: snapshot.revision,
        turnId: turn.id, kind: turn.complete ? 'variant' : 'pending' }) : undefined}
      edit={part => edit(snapshot, turn, part)} remove={remove} />
  </article>;
}
