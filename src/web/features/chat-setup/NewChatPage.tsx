import type { RunCommand } from '../../workspace/sync/useWorkspaceCommands';
import { LibraryCard } from '../../workspace/library/LibraryCard';
import type { LibraryDestination, SetupLibrary } from '../../workspace/library/library-navigation';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { resolveChatDefaults, type ChatDefaultsStatus } from '../../../shared/chat-defaults';
import type { LibrarySnapshot } from '../../../shared/library';
import { characterDropdownOptions, personaDropdownOptions, type ChatParticipantsValue } from '../../workspace/ChatParticipants';
import { Dropdown } from '../../ui/controls/Controls';
import { Icon } from '../../ui/Icon';
import { PictureSquare } from '../../ui/files/Pictures';
import { TranscriptImport } from '../../workspace/TranscriptImport';
import { locale, message as msg, t, useLocale } from '../../localization/localization';
import { useConfirmation } from '../../ui/dialogs/Confirmation';
import { sortLibraryRecords } from '../../workspace/library/library-sorting';
import { libraryLabel } from '../../localization/localization-labels';
import { useCreateChat } from './useCreateChat';

const compactLayoutQuery = '(max-width: 800px)';

export type NewChatSelections = ChatParticipantsValue & { connectionId: string | null; promptId: string | null };
export const emptyNewChatSelections: NewChatSelections = { characterId: null, personaId: null, connectionId: null, promptId: null };

export function NewChatPage({ library, defaults, busy, pendingTurnEdit, run, openLibrary, openChat, selections, chooseSelection }: {
  library: LibrarySnapshot;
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
  const scroller = useRef<HTMLElement>(null);
  const scrollBeforeSelection = useRef<number | null>(null);
  const [compact, setCompact] = useState(() => window.matchMedia(compactLayoutQuery).matches);
  const createChat = useCreateChat(run, openChat);
  const confirmStart = useConfirmation();
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const query = window.matchMedia(compactLayoutQuery);
    const update = () => setCompact(query.matches);
    query.addEventListener('change', update);
    update();
    return () => query.removeEventListener('change', update);
  }, []);
  useLayoutEffect(() => {
    const position = scrollBeforeSelection.current;
    scrollBeforeSelection.current = null;
    if (position !== null && scroller.current) scroller.current.scrollTop = position;
  }, [selections]);

  function selectParticipant(key: keyof ChatParticipantsValue, id: string) {
    // WebKit can scroll the page when a preview is replaced even if its size stays the same.
    scrollBeforeSelection.current = scroller.current?.scrollTop ?? null;
    chooseSelection(key, id || null);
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
    const title = t(isCharacter ? 'app.character' : 'libraries.persona');
    const headingId = isCharacter ? 'story-home-character' : 'story-home-persona';
    const participant = isCharacter ? character : persona;
    const canChoose = isCharacter ? library.characters.length > 1 : library.personas.length > 0;
    const blocksChat = isCharacter && !participant;
    const personaHint = !isCharacter && (compact || !participant)
      ? t(compact ? 'story_home.persona_optional' : 'story_home.persona_help')
      : null;
    return <section key={kind} className={`story-home-panel story-home-participants${blocksChat ? ' blocks-chat' : ''}`} aria-labelledby={headingId}>
      <header className="story-home-panel-heading">
        <div>
          <h2 id={headingId}>{title}</h2>
          {personaHint && <small className="muted">{personaHint}</small>}
        </div>
        {canChoose && <Dropdown aria-label={title} disabled={busy} value={participant?.id ?? ''}
          options={isCharacter ? characterDropdownOptions(library) : personaDropdownOptions(library)}
          onChange={id => selectParticipant(isCharacter ? 'characterId' : 'personaId', id)} />}
        {compact && !canChoose && !participant && <small className="muted story-home-participant-status">{t('character_editor.none_selected')}</small>}
      </header>
      {participant
        ? <LibraryCard title={participant} description={participant.description} heading="h3"
          picture={isCharacter ? <PictureSquare url={picture?.thumbnailUrl} /> : undefined}
          disabled={busy} open={() => openLibrary({ kind, id: participant.id, action: 'edit', returnTo: 'story' })} />
        : isCharacter && <CharacterPreviewPlaceholder
          description={compact ? undefined : t('story_home.no_character_selected')} />}
      <div className="actions">
        <HomeCreateAction label={t(isCharacter ? 'story_home.create_character' : 'story_home.create_persona')}
          onClick={() => create(kind)} disabled={busy} />
        {renderLibraryShortcut(kind)}
      </div>
    </section>;
  }

  const createConnection = <HomeCreateAction label={t('story_home.create_connection')}
    onClick={() => create('connections')} disabled={busy || !!connection} />;
  const connectionHeading = t('libraries.connection');
  const noConnection = t('story_home.no_connection_selected');
  function renderSelection(kind: 'connections' | 'prompts', selected: { id: string; name: string } | undefined, detail: string) {
    const records: readonly { id: string; name: string }[] = library[kind];
    if (selected && records.length === 1) return <p role="status" title={compact ? `${selected.name} — ${detail}` : undefined}>
      <strong>{selected.name}</strong>{compact ? ' ' : <br />}<span className="muted">{detail}</span>
    </p>;
    const isConnection = kind === 'connections';
    return <div className="story-home-picker">
      {records.length > 0 && <Dropdown aria-label={isConnection ? connectionHeading : t('story_home.prompt')} disabled={busy}
        value={selected?.id ?? ''} options={sortLibraryRecords(records, kind, library.dates).map(item => ({ value: item.id, label: item.name }))}
        onChange={id => chooseSelection(isConnection ? 'connectionId' : 'promptId', id)} />}
      <small className="muted" title={detail}>{detail}</small>
    </div>;
  }

  const connectionSummary = connection && renderSelection('connections', connection, connection.model);
  const defaultPanels = <div key="defaults" className="story-home-defaults">
    <section className={`story-home-panel story-home-summary${connection ? '' : ' blocks-chat'}`} aria-labelledby="story-home-connection">
      <div className="story-home-summary-content">
        {compact ? <>
          <h2 id="story-home-connection" className="story-home-connection-heading">
            <span aria-hidden={!connection || undefined}>{connectionHeading}</span>
            <span aria-hidden={!!connection || undefined}>{noConnection}</span>
          </h2>
          <div className="story-home-connection-details">
            <div aria-hidden={!!connection || undefined}>
              {createConnection}
            </div>
            {connectionSummary}
          </div>
        </> : <>
          <h2 id="story-home-connection">{connectionHeading}</h2>
          {connectionSummary ?? <p className="muted">{noConnection}</p>}
        </>}
      </div>
      <div className="actions">
        {!compact && !connection && createConnection}
        {renderLibraryShortcut('connections')}
      </div>
    </section>
    <section className={`story-home-panel story-home-summary${prompt ? '' : ' blocks-chat'}`} aria-labelledby="story-home-prompt">
      <div className="story-home-summary-content">
        <h2 id="story-home-prompt">{t('story_home.prompt')}</h2>
        {renderSelection('prompts', prompt, prompt ? t('libraries.block_count', { count: prompt.blocks.length }) : t('new_chat.prompt_required'))}
      </div>
      <div className="actions">
        {renderLibraryShortcut('prompts')}
      </div>
    </section>
  </div>;
  const participantPanels = [renderParticipantPanel('characters'), renderParticipantPanel('personas')];

  return <main ref={scroller} className={`document-panel story-home${compact ? ' story-home-compact' : ''}`} aria-labelledby="story-home-heading">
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
      {compact ? [...participantPanels, defaultPanels] : [defaultPanels, ...participantPanels]}
    </div>
    <div className="actions story-home-chat-actions">
      <button type="button" disabled={busy || !connection || !character || !prompt} onClick={event => startChat(event.currentTarget)}>{t('new_chat.start')}</button>
    </div>
  </main>;
}

type HomeActionProps = { label: string; onClick: () => void; disabled: boolean };

function HomeLibraryShortcut({ label, onClick, disabled }: HomeActionProps) {
  return <button type="button" className="quiet" disabled={disabled} onClick={onClick}>
    <span>{label}</span><Icon name="ArrowShortForward" />
  </button>;
}

function HomeCreateAction({ label, onClick, disabled }: HomeActionProps) {
  useLocale();
  return <button type="button" className="quiet" disabled={disabled} onClick={onClick} aria-label={label}>
    <Icon name="Plus" /><span>{t('libraries.create')}</span>
  </button>;
}

function CharacterPreviewPlaceholder({ description }: { description?: string }) {
  return <div className="library-card" aria-hidden={description ? undefined : true}>
    <div className="library-card-body">
      <div className="picture-square" aria-hidden="true" />
      <div className="library-card-content">
        <span className="story-home-placeholder-title" aria-hidden="true" />
        {description ? <p className="story-home-placeholder-description small muted">{description}</p>
          : <span className="story-home-placeholder-line" />}
      </div>
    </div>
  </div>;
}
