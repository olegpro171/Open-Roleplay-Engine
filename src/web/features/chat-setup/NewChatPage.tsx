import type { RunCommand } from '../../workspace/sync/useWorkspaceCommands';
import { LibraryCard } from '../../workspace/library/LibraryCard';
import type { LibraryDestination, SetupLibrary } from '../../workspace/library/library-navigation';
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { resolveChatDefaults, type ChatDefaultsStatus } from '../../../shared/chat-defaults';
import type { WorkspaceLibrary } from '../../../shared/library';
import { ParticipantField, type ChatParticipantsValue } from '../../workspace/ChatParticipants';
import { Dropdown } from '../../ui/controls/Dropdown';
import { Icon } from '../../ui/Icon';
import { PictureSquare } from '../../ui/files/Pictures';
import { TranscriptImport } from '../../workspace/TranscriptImport';
import { locale, message as msg, t, useLocale } from '../../localization/localization';
import { useConfirmation } from '../../ui/dialogs/Confirmation';
import { sortLibraryRecords } from '../../workspace/library/library-sorting';
import { libraryLabel } from '../../localization/localization-labels';
import { useCreateChat } from './useCreateChat';

export type NewChatSelections = ChatParticipantsValue & { connectionId: string | null; promptId: string | null };
export const emptyNewChatSelections: NewChatSelections = { characterId: null, personaId: null, connectionId: null, promptId: null };

export function NewChatPage({ library, defaults, busy, pendingTurnEdit, run, openLibrary, openChat, selections, chooseSelection }: {
  library: WorkspaceLibrary;
  defaults: ChatDefaultsStatus;
  busy: boolean;
  pendingTurnEdit: boolean;
  run: RunCommand;
  openLibrary: (destination: LibraryDestination) => void;
  openChat: (id: string, destination: 'story' | 'settings') => void;
  selections: NewChatSelections;
  chooseSelection: (key: keyof NewChatSelections, id: string | null) => void;
}) {
  useLocale();
  const heading = useRef<HTMLHeadingElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const scrollBeforeSelection = useRef<number | null>(null);
  const createChat = useCreateChat(run, openChat);
  const confirmStart = useConfirmation();
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => {
    const position = scrollBeforeSelection.current;
    scrollBeforeSelection.current = null;
    if (position !== null && scroller.current) scroller.current.scrollTop = position;
  }, [selections]);

  function selectParticipant(key: keyof ChatParticipantsValue, id: string | null) {
    // WebKit can scroll the page when a preview is replaced even if its size stays the same.
    scrollBeforeSelection.current = scroller.current?.scrollTop ?? null;
    chooseSelection(key, id);
  }

  const { connectionId, promptId } = resolveChatDefaults(defaults.settings, library, locale());
  const chosenConnection = library.connections.find(item => item.id === selections.connectionId);
  const chosenPrompt = library.prompts.find(item => item.id === selections.promptId);
  const connection = chosenConnection ?? library.connections.find(item => item.id === connectionId);
  const prompt = chosenPrompt ?? library.prompts.find(item => item.id === promptId);
  const character = library.characters.find(item => item.id === selections.characterId)
    ?? (library.characters.length === 1 ? library.characters[0] : undefined);
  const persona = library.personas.find(item => item.id === selections.personaId);
  const picture = library.characterPictures.find(item => item.characterId === character?.id);
  const create = (kind: SetupLibrary) => openLibrary({ kind, action: 'create', returnTo: 'story' });
  const browse = (kind: LibraryDestination['kind']) => openLibrary({ kind, action: 'browse' });

  function renderLibraryShortcut(kind: SetupLibrary | 'prompts') {
    return <HomeLibraryShortcut label={libraryLabel(kind)} onClick={() => browse(kind)} disabled={busy} />;
  }

  function confirmNewChat(returnFocus: HTMLElement, label: 'new_chat.start' | 'story_home.import_chat', start: () => void) {
    if (busy) return;
    if (!pendingTurnEdit) { start(); return; }
    confirmStart({
      title: msg(label),
      message: msg('new_chat.discard_turn_edit'),
      actionLabel: msg(label),
      returnFocus,
      onConfirm: start,
    });
  }

  function startChat(returnFocus: HTMLElement) {
    if (!connection || !character || !prompt) return;
    confirmNewChat(returnFocus, 'new_chat.start', () => void createChat(character, {
      personaId: persona?.id ?? null, connectionId: chosenConnection?.id, promptId: chosenPrompt?.id,
    }));
  }

  function renderParticipantPanel(kind: 'characters' | 'personas') {
    const isCharacter = kind === 'characters';
    const headingId = isCharacter ? 'story-home-character' : 'story-home-persona';
    const participant = isCharacter ? character : persona;
    const canChoose = isCharacter ? library.characters.length > 1 : library.personas.length > 0;
    const createLabel = t(isCharacter ? 'story_home.create_character' : 'story_home.create_persona');
    return <section className={`story-home-panel story-home-participants${isCharacter && !participant ? ' blocks-chat' : ''}`} aria-labelledby={headingId}>
      <header className="story-home-panel-heading">
        <div className="story-home-label">
          <h2 id={headingId}>{t(isCharacter ? 'app.character' : 'libraries.persona')}</h2>
          {!isCharacter && !participant && <small className="muted">{t('story_home.persona_optional')}</small>}
        </div>
        {!participant && renderLibraryShortcut(kind)}
        <div className="story-home-choice">
          {canChoose && <ParticipantField kind={kind} newChat library={library} disabled={busy} value={participant?.id ?? null}
            change={id => selectParticipant(isCharacter ? 'characterId' : 'personaId', id)} />}
          <HomeCreateAction label={createLabel} compact={canChoose || !!participant} onClick={() => create(kind)} disabled={busy} />
        </div>
        {participant && renderLibraryShortcut(kind)}
      </header>
      {participant && <LibraryCard title={participant} description={participant.description ?? ''} heading="h3"
        picture={isCharacter ? <PictureSquare url={picture?.thumbnailUrl} /> : undefined}
        disabled={busy} open={() => openLibrary({ kind, id: participant.id, action: 'edit', returnTo: 'story' })} />}
    </section>;
  }

  function renderDefault(kind: 'connections' | 'prompts', selected: { id: string; name: string } | undefined, detail: string) {
    const records: readonly { id: string; name: string }[] = library[kind];
    const isConnection = kind === 'connections';
    const headingId = isConnection ? 'story-home-connection' : 'story-home-prompt';
    const title = t(isConnection ? 'libraries.connection' : 'story_home.prompt');
    const emptyPrompts = !isConnection && !records.length;
    let choice: ReactNode;
    if (emptyPrompts) {
      choice = <button type="button" className="secondary" disabled={busy} onClick={() => browse('prompts')}>
        <Icon name="FolderOutline" />{t('story_home.open_prompts')}
      </button>;
    } else if (!records.length) {
      choice = <HomeCreateAction label={t('story_home.create_connection')} onClick={() => create('connections')} disabled={busy} />;
    } else if (selected && records.length === 1) {
      choice = <p role="status" title={`${selected.name} — ${detail}`}><strong>{selected.name}</strong><small className="muted">{detail}</small></p>;
    } else {
      choice = <div className="story-home-picker">
        <Dropdown aria-label={title} disabled={busy} value={selected?.id ?? ''}
          placeholder={isConnection ? undefined : t('story_home.choose_prompt')}
          options={sortLibraryRecords(records, kind, library.dates).map(item => ({ value: item.id, label: item.name }))}
          onChange={id => chooseSelection(isConnection ? 'connectionId' : 'promptId', id)} />
        {detail && <small className="muted">{detail}</small>}
      </div>;
    }
    return <section className={`story-home-panel story-home-summary${selected ? '' : ' blocks-chat'}`} aria-labelledby={headingId}>
      <header className="story-home-panel-heading">
        <h2 id={headingId}>{title}</h2>
        {!emptyPrompts && renderLibraryShortcut(kind)}
      </header>
      {choice}
    </section>;
  }

  const missing = [
    ...(!character ? [t('story_home.need_character')] : []),
    ...(!connection ? [t('story_home.need_connection')] : []),
    ...(!prompt ? [t('story_home.need_prompt')] : []),
  ];
  return <main className="story-home" aria-labelledby="story-home-heading">
    <div ref={scroller} className="document-panel story-home-scroll">
      <header className="story-home-heading">
        <h1 ref={heading} id="story-home-heading" tabIndex={-1}>{t('libraries.new_chat')}</h1>
        <TranscriptImport destination={{ kind: 'chat', library }} disabled={busy} created={id => openChat(id, 'settings')}
          renderTrigger={(open, ref) => <button ref={ref} type="button" className="text-link" disabled={busy}
            title={t('transcript_import.chat')} onClick={event => confirmNewChat(event.currentTarget, 'story_home.import_chat', open)}>
            <Icon name="Import" /><span>{t('story_home.import_chat')}</span>
          </button>} />
        {library.chats.length > 0 && <button type="button" className="text-link" disabled={busy} onClick={() => browse('chats')}>
          <span>{t('story_home.open_chats')}</span><Icon name="ArrowShortForward" />
        </button>}
      </header>
      <div className="story-home-panels">
        {renderParticipantPanel('characters')}
        {renderParticipantPanel('personas')}
        {renderDefault('connections', connection, connection?.model ?? '')}
        {renderDefault('prompts', prompt, prompt ? t('libraries.block_count', { count: prompt.blockCount }) : '')}
      </div>
    </div>
    <footer className="story-home-chat-actions">
      {missing.length > 0 && <span id="story-home-missing" className="muted" role="status">
        {t('story_home.missing', { items: new Intl.ListFormat(locale()).format(missing) })}
      </span>}
      <button type="button" disabled={busy || missing.length > 0} aria-describedby={missing.length ? 'story-home-missing' : undefined}
        onClick={event => startChat(event.currentTarget)}>{t('new_chat.start')}</button>
    </footer>
  </main>;
}

type HomeActionProps = { label: string; onClick: () => void; disabled: boolean };

function HomeLibraryShortcut({ label, onClick, disabled }: HomeActionProps) {
  return <button type="button" className="quiet story-home-library" disabled={disabled} onClick={onClick} aria-label={label} title={label}>
    <Icon name="FolderOutline" />
  </button>;
}

function HomeCreateAction({ label, onClick, disabled, compact }: HomeActionProps & { compact?: boolean }) {
  useLocale();
  return <button type="button" className={compact ? 'quiet' : 'secondary'} disabled={disabled} onClick={onClick} aria-label={label} title={compact ? label : undefined}>
    <Icon name="Plus" /><span>{compact ? t('libraries.create') : label}</span>
  </button>;
}
