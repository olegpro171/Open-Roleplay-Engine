import { InlineNotice } from '../../../ui/InlineNotice';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { impersonateSchema, type SuggestionChoice } from '../../../../shared/contracts';
import type { StoryGeneration, StorySuggestion } from '../../../../shared/transcript';
import type { ChatTextScale } from '../../../../shared/appearance';
import { ChatMarkdown } from '../../../ui/text/ChatMarkdown';
import type { SuggestionReads } from '../../../workspace/sync/retained-reads';
import { api, datasetChanged } from '../../../platform/api';
import { errorText, t, useLocale, type MessageText } from '../../../localization/localization';
import { newId } from '../../../platform/uuid';
import { GenerationProgress, ReasoningPreview } from '../transcript/Reasoning';
import { storyShortcutProps, useStoryCommands } from '../../../platform/input/story-shortcuts';
import { VariantSelector } from '../transcript/ResponseVariants';
import { TurnActionButton } from '../transcript/TurnActionButton';
import { useTurnLayout } from '../transcript/useTurnLayout';
import { TurnUsage } from '../transcript/TurnUsage';
import { ScrollFollow } from '../transcript/scroll-follow';
import { stagedCommand } from '../../../workspace/sync/staged-command';

export function impersonate(chatId: string, revision: number, draft: string, suggestion?: StorySuggestion) {
  return stagedCommand('impersonate', chatId, impersonateSchema,
    () => ({ requestId: newId(), sessionId: suggestion?.sessionId ?? newId(), revision, draft }), command =>
      api(`/chats/${encodeURIComponent(chatId)}/impersonate`, 'POST', command, AbortSignal.timeout(8000)),
    command => command.draft === draft && command.requestId !== suggestion?.requestId
      && (!suggestion || command.sessionId === suggestion.sessionId));
}

export type SendableSuggestion = { chatId: string; attemptId: string; text: string };

export function SuggestionPanel({ retained, chatId, attempt, generation, showReasoning, showUsage, draft, speechColor, textScale, canGenerate, canReplace,
  canSend, replace, send, onSendable, retry, stop, dismiss, preparing, actionsBlocked }: {
  retained: SuggestionReads; chatId: string; generation?: StoryGeneration; showReasoning: boolean; attempt: StorySuggestion;
  showUsage: boolean; speechColor: string; textScale: ChatTextScale;
  draft: string; canGenerate: boolean; canReplace: boolean; replace: (text: string) => void;
  canSend: boolean; send: () => void; onSendable: (suggestion: SendableSuggestion | null) => void;
  retry: () => void; stop?: () => void; dismiss: () => void; preparing: boolean; actionsBlocked: boolean;
}) {
  useLocale();
  const { controls, labels } = useTurnLayout();
  const session = attempt.sessionId;
  const [selected, select] = useState(retained.selection);
  const [version, reload] = useState(0);
  const [loaded, setLoaded] = useState<{ request: string; choice: SuggestionChoice | null }>();
  const [failure, setFailure] = useState<{ request: string; error: MessageText }>();
  const [streamed, setStreamed] = useState<{ attemptId: string; text: string }>();
  const content = useRef<HTMLDivElement>(null);
  const follow = useRef(new ScrollFollow()).current;
  const lastView = useRef<string | null>(null);
  const running = attempt.status === 'running';
  const failed = attempt.status === 'failed' || attempt.status === 'interrupted';
  const number = selected?.attempt === attempt.id ? selected.number : attempt.completedCount;
  const request = [attempt.id, attempt.status, number, version].join(':');
  const choiceKey = session + ':' + number;
  const savedChoice = retained.choices.get(choiceKey);
  useEffect(() => {
    if (running || !number || savedChoice) return;
    const controller = new AbortController();
    const path = `/chats/${encodeURIComponent(chatId)}/suggestions/${encodeURIComponent(session)}`;
    api<SuggestionChoice | null>(path + '?version=' + number, 'GET', undefined, controller.signal)
      .then(choice => {
        if (controller.signal.aborted || datasetChanged()) return;
        if (choice) retained.choices.save(choiceKey, choice);
        setLoaded({ request, choice });
      })
      .catch(reason => { if (!controller.signal.aborted) setFailure({ request, error: errorText(reason) }); });
    return () => controller.abort();
  }, [request, chatId, session, number, running, savedChoice, choiceKey, retained]);
  const choice = savedChoice ?? loaded?.choice;
  const ready = !number || Boolean(savedChoice) || loaded?.request === request;
  const error = !ready && failure?.request === request ? failure.error : undefined;
  const total = attempt.completedCount + Number(running);
  const activeNumber = running ? total : number;
  const visibleChoice = choice?.number === activeNumber ? choice : null;
  const partial = generation?.partialText ?? '';
  const reasoning = generation?.reasoningText?.trim() ? generation.reasoningText : '';
  // Story can report success before the separate read of the saved choice returns.
  if (partial && (streamed?.attemptId !== attempt.id || streamed.text !== partial)) {
    setStreamed({ attemptId: attempt.id, text: partial });
  }
  const awaitingSavedText = attempt.status === 'succeeded' && !ready && number === attempt.completedCount;
  const text = running ? partial : visibleChoice?.text
    ?? (awaitingSavedText && streamed?.attemptId === attempt.id ? streamed.text : '');
  const preview = running && showReasoning && !partial ? reasoning : '';
  const loadingText = awaitingSavedText && !text && !error;
  // A live slot and its saved version share their reading position.
  const view = `${attempt.id}:${activeNumber}`;
  useLayoutEffect(() => {
    const node = content.current;
    if (!node) return;
    if (lastView.current !== view) {
      lastView.current = view;
      follow.following = running;
      node.scrollTop = 0;
      follow.rememberPosition(node);
    } else follow.readMovement(node);
    if (follow.following) follow.scrollToEnd(node);
  }, [follow, view, running, text, preview, loadingText]);

  const progress = running && <GenerationProgress streaming={Boolean(partial)} preparing={preparing} phase={generation?.phase} />;
  const selectedChoice = ready && !running ? visibleChoice : null;
  const actionableChoice = actionsBlocked ? null : selectedChoice;
  const selectedText = selectedChoice?.text;
  useLayoutEffect(() => {
    onSendable(selectedText === undefined ? null : { chatId, attemptId: attempt.id, text: selectedText });
  }, [selectedText, chatId, attempt.id, onSendable]);
  const canApply = actionableChoice && canReplace && actionableChoice.text !== draft;
  const regenerate = ready && canGenerate && !running && !actionsBlocked ? retry : undefined;
  useStoryCommands(true, { regenerate }, 'turn');
  const nextAction = error ? { label: t('app.retry_loading'), run: () => reload(v => v + 1) }
    : regenerate && activeNumber === total ? { label: t('impersonate.generate'), run: regenerate, shortcut: 'regenerate' as const } : undefined;

  return <section className="suggestion-panel" aria-label={t('impersonate.title')}>
    <div className="suggestion-heading">
      <strong>{t('impersonate.title')}</strong>
      {showUsage && !running && ready && visibleChoice && <TurnUsage usage={visibleChoice.usage} title={t('impersonate.usage')} />}
    </div>
    {(failed || error) && <div className="suggestion-feedback" tabIndex={0}>
      {failed && <InlineNotice role="status" title={t('notice.suggestion')} message={attempt.errorMessage ?? attempt.error} />}
      {error && <InlineNotice message={error} />}
    </div>}
    <div className="suggestion-content" ref={content} tabIndex={0}
      onLoadCapture={event => { if (follow.following) follow.scrollToEnd(event.currentTarget); }} onScroll={event => follow.readMovement(event.currentTarget)}>
      {preview && <ReasoningPreview text={preview} />}
      <div className="suggestion-prose">
        {text ? <ChatMarkdown text={text} speechColor={speechColor} textScale={textScale}>{progress}</ChatMarkdown> : progress}
        {loadingText && <span className="muted" role="status">{t('impersonate.loading')}</span>}
      </div>
    </div>
    <div ref={controls} className="turn-controls suggestion-controls" data-labels={labels}>
      <VariantSelector kind="suggestion" number={activeNumber} total={total} selectionIdentity={request}
        locked={running || (!ready && !error)} nextAction={nextAction}
        choose={number => {
          retained.selection = { attempt: attempt.id, number };
          select(retained.selection);
        }} />
      <div className="turn-actions">
        <TurnActionButton {...storyShortcutProps(running ? 'cancel' : undefined)} action="cancel" label={t('character_import.cancel')} aria-hidden={!running || undefined}
          disabled={!running || !stop} onClick={stop} />
        <TurnActionButton action="send" label={t('app.send')} disabled={!canSend || !actionableChoice}
          onClick={send} />
        <TurnActionButton action="edit" label={t('impersonate.edit')} disabled={!canApply}
          onClick={() => { if (actionableChoice) replace(actionableChoice.text); }} />
        <TurnActionButton action="dismiss" label={t('app.dismiss')} disabled={running || actionsBlocked} onClick={dismiss} />
      </div>
    </div>
  </section>;
}
