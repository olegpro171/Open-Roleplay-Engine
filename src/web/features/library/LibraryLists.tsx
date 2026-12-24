import { downloadJsonText } from '../../platform/downloads';
import type { RunCommand } from '../../workspace/sync/useWorkspaceCommands';
import { cardShortcutProps, LibraryCard } from '../../workspace/library/LibraryCard';
import type { LibraryBrowse } from './useLibraryBrowse';
import type { LibraryNotice, LibraryRecord } from './library-editing';
import { useMemo, type ReactNode } from 'react';
import { ActionMenu } from '../../ui/controls/ActionMenu';
import { t, message as msg, useLocale, locale, currentPack } from '../../localization/localization';
import { libraryLabel } from '../../localization/localization-labels';
import { sortLibraryItems } from '../../workspace/library/library-sorting';
import { chatGroupId, preferredBranch } from '../../workspace/chat-selection';
import { ActivityTime } from '../../ui/ActivityTime';
import { newId } from '../../platform/uuid';
import { Icon } from '../../ui/Icon';
import type { ChatDefaultsStatus, ChatDefaultKind } from '../../../shared/chat-defaults';
import { useConfirmation } from '../../ui/dialogs/Confirmation';
import type { LibraryDeletionTarget } from './LibraryDeletionDialog';
import { CharacterAvatar, PictureSquare } from '../../ui/files/Pictures';
import { characterLabel, type ChatSummary, type LibraryKind, type LibrarySnapshot, type Saved } from '../../../shared/library';
import type { ConnectionFileAction } from './connections/ConnectionFileDialog';
import { TagChips } from './characters/Tags';
import { characterTagIndex, matchesCharacterTags } from '../../../shared/tags';
import { api } from '../../platform/api';

type ListProps = {
  library: LibrarySnapshot;
  browse: LibraryBrowse;
  busy: boolean;
  run: RunCommand;
};

function libraryCardDescription(section: LibraryKind, item: LibraryRecord): string {
  if ('model' in item) return item.model;
  const description = 'description' in item ? item.description : '';
  return section === 'personas' && !description.trim() ? t('libraries.no_description') : description;
}

function libraryCardDetails(item: LibraryRecord, promptTextTokens: number | undefined): ReactNode {
  if ('entries' in item) {
    const total = item.entries.length;
    const enabled = item.entries.filter(entry => entry.enabled).length;
    return enabled === total
      ? t('libraries.entry_count', { count: total })
      : t('libraries.entries_enabled', { length: total, length2: enabled });
  }
  if ('blocks' in item) {
    const count = item.blocks.length;
    return promptTextTokens === undefined
      ? t('libraries.block_count', { count })
      : t('libraries.prompt_card_count', { count, tokens: promptTextTokens.toLocaleString(locale()) });
  }
  if ('minTail' in item) return <span className="memory-preset-stats">
    <span>{t(item.minTailTokens === undefined ? 'libraries.tail_turns' : 'libraries.tail_tokens',
      { value: (item.minTailTokens ?? item.minTail).toLocaleString(locale()) })}</span>
    <span>{t('libraries.batch_count', { value: item.batchSize.toLocaleString(locale()) })}</span>
  </span>;
}

function download(value: unknown, name: string) {
  downloadJsonText(JSON.stringify(value, null, 2), name, 1000);
}

function matchesSearch(value: string, query: string): boolean {
  return value.normalize('NFC').toLowerCase().includes(query);
}
function matchesLibraryRecord(record: LibraryRecord, query: string): boolean {
  if (!query || matchesSearch(record.name, query)) return true;
  const matches = (value: string) => matchesSearch(value, query);
  if ('titleComment' in record && record.titleComment && matches(record.titleComment)) return true;
  if ('description' in record && matches(record.description)) return true;
  if ('model' in record && matches(record.model)) return true;
  return 'entries' in record && record.entries.some(entry => matches(entry.name) || matches(entry.comment) || matches(entry.content) || entry.keys.some(matches) || entry.secondaryKeys.some(matches));
}

function usePictures(library: LibrarySnapshot) {
  return useMemo(() => new Map(library.characterPictures.map(picture => [picture.characterId, picture])), [library.characterPictures]);
}

export function LibraryChats({ library, browse, busy, run, currentBranchId, branchSelections, openChat }: ListProps & {
  currentBranchId: string | null;
  branchSelections: ReadonlyMap<string, string>;
  openChat: (id: string) => void;
}) {
  useLocale();
  const confirmAction = useConfirmation();
  const pictureIndex = usePictures(library);
  const { sort, query } = browse;
  const displayLanguage = currentPack();
  const visibleChats = useMemo(() => {
    const groups = new Map<string, ChatSummary[]>();
    for (const branch of library.chats) {
      const id = chatGroupId(branch);
      const siblings = groups.get(id);
      if (siblings) siblings.push(branch);
      else groups.set(id, [branch]);
    }
    const cards = [];
    for (const [id, branches] of groups) {
      const branch = preferredBranch(branches, branchSelections.get(id));
      if (!branch || !matchesSearch(branch.title, query)) continue;
      const lastMessageAt = branches.reduce<string | null>((latest, item) =>
        item.lastMessageAt && (!latest || item.lastMessageAt > latest) ? item.lastMessageAt : latest, null);
      cards.push({ id, branch, branches, lastMessageAt, running: branches.some(item => item.running) });
    }
    return sortLibraryItems(cards, sort, card => card.branch.title, card => ({
      createdAt: card.branch.createdAt, updatedAt: card.branch.updatedAt, lastMessageAt: card.lastMessageAt,
    }));
  }, [library.chats, branchSelections, query, sort, displayLanguage]);
  const chatDateFormat = useMemo(() => new Intl.DateTimeFormat(displayLanguage.locale, {
    dateStyle: 'medium', timeStyle: 'short',
  }), [displayLanguage.locale]);

  return <div className="library-list chat-list">
    {visibleChats.map(({ id, branch, branches, lastMessageAt, running }, index) => {
      const isCurrent = currentBranchId === branch.id;
      const messageTime = lastMessageAt ? Date.parse(lastMessageAt) : NaN;
      return <article key={id} className="chat-card">
        <CharacterAvatar url={branch.characterId ? pictureIndex.get(branch.characterId)?.thumbnailUrl : undefined} />
        <div className="chat-card-text">
          <h2><button type="button" className="chat-card-open" {...cardShortcutProps(index)} aria-current={isCurrent || undefined}
            onClick={() => openChat(branch.id)}>{branch.title}</button></h2>
          <div className="chat-card-meta">
            <span>{t('counts.turns', { count: branch.turnCount })}</span>
            {isCurrent && <span className="chat-card-current">{t('chat_workspace.current_chat')}</span>}
            {running && <span>{t('branches.response_running')}</span>}
          </div>
        </div>
        {lastMessageAt && Number.isFinite(messageTime)
          ? <ActivityTime key={lastMessageAt} timestamp={lastMessageAt} messageTime={messageTime} dateFormat={chatDateFormat} />
          : branches.every(item => item.turnCount === 0) &&
            <span className="chat-card-activity">{t('libraries.chat_no_messages')}</span>}
        <div className="chat-card-actions">
          <ActionMenu label={t('libraries.actions_for', { name: branch.title })} disabled={busy || running} revision={branch.revision}>
            <button type="button" className="secondary" role="menuitem" tabIndex={-1} aria-haspopup="dialog" onClick={() => {
              confirmAction({
                confirmOnEnter: true, title: msg('libraries.delete_chat'),
                message: msg(branches.length > 1 ? 'branches.delete_chat' : 'libraries.delete_and_all_its_turns_and_requests', { title: branch.title }),
                actionLabel: msg('libraries.delete_chat_2'),
                onConfirm: () => { void run(() => api(`/chats/${branch.id}`, 'DELETE', {
                  revision: branch.revision, branches: branches.map(({ id, revision }) => ({ id, revision })),
                })); },
              });
            }}><Icon name="TrashOutline" />{t('libraries.delete_chat_2')}</button>
          </ActionMenu>
        </div>
      </article>;
    })}
    {library.chats.length === 0 && <p className="muted">{t("libraries.create_a_chat_to_start_your_next")}</p>}
    {query && visibleChats.length === 0 && library.chats.length > 0 && <p className="muted" role="status">{t("libraries.no_chats_match_your_search")}</p>}
  </div>;
}

type RecordsProps = ListProps & {
  section: LibraryKind;
  defaults: ChatDefaultsStatus;
  emptyGuide: boolean;
  editRecord: (id: string) => void;
  setWarning: (notice: LibraryNotice) => void;
  setDeletion: (target: LibraryDeletionTarget) => void;
  setConnectionFile: (action: ConnectionFileAction) => void;
};

export function LibraryRecords({
  library, browse, busy, run, section, defaults, emptyGuide, editRecord, setWarning, setDeletion, setConnectionFile,
}: RecordsProps) {
  useLocale();
  const confirmAction = useConfirmation(section);
  const pictureIndex = usePictures(library);
  const { sort, query, filters, setFilters } = browse;
  const displayLanguage = currentPack();
  const tagCatalog = useMemo(() => new Map(library.tags.map(tag => [tag.id, tag])), [library.tags]);
  const tagIndex = useMemo(() => characterTagIndex(library.characterTags), [library.characterTags]);
  const visibleRecords = useMemo<Saved<LibraryRecord>[]>(() => {
    return sortLibraryItems(library[section].filter(record => matchesLibraryRecord(record, query)
      && (section !== 'characters' || matchesCharacterTags(tagIndex.get(record.id), filters))), sort, record => characterLabel(record), record => library.dates[record.id]);
  }, [section, library, query, tagIndex, filters, sort, displayLanguage]);

  async function duplicate(item: Saved<LibraryRecord>) {
    if (section === 'characters' || section === 'connections') {
      await api(`/library/${section}/${item.id}/duplicate`, 'POST', { revision: library.revision });
    } else {
      const { id: _id, revision: _revision, ...data } = item;
      await api('/library', 'POST', { kind: section, revision: library.revision, data: {
        ...data, name: `${item.name.slice(0, 90)} copy`,
        ...('entries' in data ? { entries: data.entries.map(entry => ({ ...entry, id: newId() })) } : {}),
      } });
    }
    if (section === 'connections' && !('chatgptAccountId' in item)) {
      setWarning({ message: msg("libraries.connection_copied_add_its_api_key_in") });
    } else if (section === 'characters' && 'lorebookId' in item && item.lorebookId) {
      setWarning({ message: msg("libraries.character_copied_its_default_lorebook_is_shared") });
    }
  }
  function updatePreset(item: Saved<LibraryRecord>, returnFocus: HTMLButtonElement) {
    const preset = library.builtinPresets?.[item.id];
    if (!preset?.updateAvailable || !library.builtinPresetCatalog) return;
    const update = () => {
      void run(async () => {
        await api(`/library/builtin/${encodeURIComponent(item.id)}/update`, 'POST', {
          revision: library.revision, catalog: library.builtinPresetCatalog, confirmModified: preset.modified,
        });
      });
    };
    if (preset.modified) {
      confirmAction({
        title: msg('builtin_presets.update_title', { name: item.name }), message: msg('builtin_presets.update_warning'),
        actionLabel: msg('builtin_presets.update'), returnFocus, onConfirm: update,
      });
    } else update();
  }

  return <>
    {section === 'characters' && !emptyGuide && filters.length > 0 && <div className="character-active-filters" aria-label={t("libraries.active_tag_filters")} role="group">
      <TagChips tags={library.tags} catalog={tagCatalog} selected={filters} remove={id => setFilters(filters.filter(value => value !== id))} />
      <button type="button" className="quiet" onClick={() => setFilters([])}>{t("libraries.clear_filters")}</button>
      <span className="small muted" role="status">{t("libraries.of_characters", { length: visibleRecords.length, length2: library.characters.length })}</span>
    </div>}
    <div className={`library-list ${section === 'characters' || section === 'personas' ? 'participant-card-list' : 'soft-card-list'}`}>
      {visibleRecords.map((item, index) => <LibraryCard shortcutIndex={index} key={item.id} title={item}
        picture={section === 'characters' ? <PictureSquare url={pictureIndex.get(item.id)?.thumbnailUrl} /> : undefined}
        disabled={busy} open={() => editRecord(item.id)}
        description={libraryCardDescription(section, item)}
        details={libraryCardDetails(item, library.promptTextTokens?.[item.id])}
        titleAction={library.builtinPresets?.[item.id]?.updateAvailable &&
          <button type="button" className="quiet" disabled={busy}
            aria-haspopup={library.builtinPresets[item.id].modified ? 'dialog' : undefined}
            onClick={event => updatePreset(item, event.currentTarget)}>{t('builtin_presets.update')}</button>}
        tokenEstimate={section === 'characters' || section === 'personas' ? library.participantTextTokens?.[item.id] : undefined}
        tools={<>
          {(section === 'prompts' || section === 'connections' || section === 'contexts') && <DefaultBookmark kind={section} item={item} defaults={defaults} libraryRevision={library.revision} busy={busy} run={run} />}
          <ActionMenu label={t('libraries.actions_for', { name: characterLabel(item) })} disabled={busy} revision={library.revision}>
            <button className="secondary" role="menuitem" tabIndex={-1} aria-label={section === 'characters' ? t("libraries.duplicate", { value: characterLabel(item) }) : undefined} disabled={busy} onClick={() => void run(() => duplicate(item))}><Icon name="CopyOutline" />{t("libraries.duplicate_2")}</button>
            {section === 'connections' ? <button type="button" className="secondary" role="menuitem" tabIndex={-1} disabled={busy} aria-haspopup="dialog" onClick={() => {
              setConnectionFile({ kind: 'export', id: item.id, name: item.name, chatgpt: 'chatgptAccountId' in item });
            }}><Icon name="Upload" />{t('connection_files.export_button')}</button> : <button className="secondary" role="menuitem" tabIndex={-1} aria-label={section === 'characters' ? t("libraries.export_json", { value: characterLabel(item) }) : undefined} onClick={() => void run(async () => download(await api(`/library/${section}/${item.id}/export`), `${item.name.replace(/[^a-z0-9_-]/gi, '_')}.json`))}><Icon name="Upload" />{section === 'characters' ? t("libraries.export_json_2") : t("libraries.export")}</button>}
            <button type="button" className="secondary" role="menuitem" tabIndex={-1}
                aria-label={section === 'characters' ? t('libraries.delete', { value: characterLabel(item) }) : undefined}
                aria-haspopup="dialog" disabled={busy} onClick={() => setDeletion({ kind: section, id: item.id })}>
                <Icon name="TrashOutline" />{t('libraries.delete_2')}
            </button>
          </ActionMenu>
        </>} />)}
      {!emptyGuide && library[section].length === 0 && <p className="muted">{t("libraries.empty_section")}</p>}
      {section !== 'characters' && query && visibleRecords.length === 0 && library[section].length > 0 && <p className="muted" role="status">{t("libraries.no_match_your_search", { value: libraryLabel(section).toLowerCase() })}</p>}
    </div>
    {section === 'characters' && library.characters.length > 0 && visibleRecords.length === 0 && <p role="status">{query ? filters.length ? t("libraries.no_characters_match_your_search_and_selected") : t("libraries.no_characters_match_your_search") : t("libraries.no_characters_match_all_selected_tags_clear")}</p>}
  </>;
}

function DefaultBookmark({ kind, item, defaults, libraryRevision, busy, run }: {
  kind: ChatDefaultKind; item: { id: string; name: string }; defaults: ChatDefaultsStatus;
  libraryRevision: number; busy: boolean; run: RunCommand;
}) {
  useLocale();
  const selected = defaults.settings[kind] === item.id;
  const label = t(selected ? 'libraries.clear_default' : 'libraries.set_default', { name: item.name });
  return <button type="button" className="quiet library-default" aria-label={label} title={label} aria-pressed={selected} disabled={busy}
    onClick={() => void run(() => api('/application/chat-defaults', 'PUT', {
      revision: defaults.revision, libraryRevision, kind, id: selected ? null : item.id,
    }))}><Icon name={selected ? 'Bookmark' : 'BookmarkOutline'} /></button>;
}
