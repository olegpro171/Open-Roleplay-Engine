import { useEffect, useRef, useState } from 'react';
import { characterLabel, personaLabel, type WorkspaceLibrary } from '../../shared/library';
import { t, useLocale } from '../localization/localization';
import { FadingLabel } from '../ui/controls/FadingLabel';
import { CharacterAvatar } from '../ui/files/Pictures';
import { Icon } from '../ui/Icon';
import { ParticipantPicker } from './library/ParticipantPicker';

export type ChatParticipantsValue = { characterId: string | null; personaId: string | null };

export function ParticipantField({ kind, library, value, change, disabled, newChat = false }: {
  kind: 'characters' | 'personas';
  newChat?: boolean;
  library: WorkspaceLibrary;
  value: string | null;
  change: (id: string | null) => void;
  disabled: boolean;
}) {
  useLocale();
  const trigger = useRef<HTMLButtonElement>(null);
  const [initialSearch, setInitialSearch] = useState<string | null>(null);
  useEffect(() => { if (disabled) setInitialSearch(null); }, [disabled]);
  const isCharacter = kind === 'characters';
  const selected = library[kind].find(item => item.id === value);
  const picture = isCharacter && selected ? library.characterPictures.find(item => item.characterId === value) : undefined;
  const label = selected ? (isCharacter ? characterLabel : personaLabel)(selected) : t('character_editor.none_selected');
  const open = !disabled && initialSearch !== null;
  return <div className="dropdown">
    <button ref={trigger} type="button" className="select-trigger participant-trigger" disabled={disabled}
      aria-label={t(isCharacter ? 'app.character' : 'libraries.persona')} aria-description={label}
      aria-haspopup="dialog" aria-expanded={open} onClick={() => setInitialSearch('')}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          setInitialSearch('');
        } else if (event.key.length === 1 && event.key !== ' ') {
          event.preventDefault();
          setInitialSearch(event.key);
        }
      }}>
      <span className="select-option-content">
        {!newChat && isCharacter && selected && <span className="select-option-leading"><CharacterAvatar url={picture?.thumbnailUrl} /></span>}
        <FadingLabel className="select-label select-option-text" label={newChat ? t(selected ? 'story_home.change' : 'story_home.select') : label} />
      </span>
      <Icon name="ArrowShortBottom" />
    </button>
    {open && <ParticipantPicker kind={kind} library={library} value={selected?.id ?? null}
      opener={trigger.current} required={newChat && isCharacter} initialSearch={initialSearch} close={() => setInitialSearch(null)}
      select={id => { change(id); setInitialSearch(null); }} />}
  </div>;
}

export function ChatParticipants({ library, value, change, disabled }: {
  library: WorkspaceLibrary;
  value: ChatParticipantsValue;
  change: (value: ChatParticipantsValue) => void;
  disabled: boolean;
}) {
  useLocale();
  return <>
    <label>{t('app.character')}<ParticipantField kind="characters" library={library} disabled={disabled}
      value={value.characterId} change={characterId => change({ characterId, personaId: value.personaId })} /></label>
    <label>{t('libraries.persona')}<ParticipantField kind="personas" library={library} disabled={disabled}
      value={value.personaId} change={personaId => change({ personaId, characterId: value.characterId })} /></label>
  </>;
}
