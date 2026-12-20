import { NumberDraftContext, NumberInput, useNumberDraft } from '../../ui/controls/NumberInput';
import type { RunCommand } from '../../workspace/sync/useWorkspaceCommands';
import type { LibraryTarget } from '../../workspace/library/library-navigation';
import { sameDraftValue } from '../../ui/editors/same-draft-value';
import { ReadFailure } from '../../ui/InlineNotice';
import { CacheInputLimit, cacheSetup, hasLimitDraft, MemoryModeField } from '../../workspace/context/MemoryModeField';
import { hasPromptMarker } from '../../../shared/library';
import { roleplayConnectionId } from '../../../shared/chat-defaults';
import { activeMemoryMode } from '../../../shared/memory-mode';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { StorySnapshot } from '../../../shared/transcript';
import type { LibraryKind, LibrarySnapshot, editSelectionsSchema } from '../../../shared/library';
import type { PromptDiagnostic } from '../../../shared/prompt-diagnostics';
import { api } from '../../platform/api';
import { characterDropdownOptions, personaDropdownOptions } from '../../workspace/ChatParticipants';
import { ChatWorkspace } from '../../workspace/ChatWorkspace';
import { Dropdown } from '../../ui/controls/Dropdown';
import { useWarnOnEditorLeave, type useEditorLeaveGuard } from '../../ui/editors/EditorLeaveGuard';
import { Icon } from '../../ui/Icon';
import { sortLibraryRecords } from '../../workspace/library/library-sorting';
import { errorText, formatMessage, message as msg, t, useLocale, type MessageText } from '../../localization/localization';
import { saveMemoryCleanupCopy, useMemoryCleanup } from '../../workspace/context/MemoryCleanupReview';
import { ConditionWarning, WarningDetails } from '../../ui/dialogs/WarningDialog';
import { actionShortcutProps } from '../../platform/input/action-shortcuts';
import { SaveInPlaceShortcut, savesInPlace, useSaveAndExitShortcut } from '../../ui/editors/SaveInPlaceShortcut';
import { finishEditorFieldOnEnter } from '../../ui/editors/editor-field-keys';

type Selection = ReturnType<typeof editSelectionsSchema.parse>;
type SelectionKey = Exclude<keyof Selection, 'title' | 'targetInputTokens' | 'memoryMode' | 'cacheInputLimit'>;

function selection(snapshot: StorySnapshot): Selection {
  const settings = snapshot.settings;
  return {
    title: settings.title,
    memoryMode: settings.memoryMode ?? 'target',
    cacheInputLimit: settings.cacheInputLimit,
    targetInputTokens: settings.targetInputTokens,
    connectionId: settings.connectionId,
    promptId: settings.promptId,
    characterId: settings.characterId ?? null,
    personaId: settings.personaId ?? null,
    contextPresetId: settings.contextPresetId ?? null,
    lorebookId: settings.lorebookId ?? null,
  };
}

function libraryDropdownOptions(library: LibrarySnapshot, kind: Exclude<LibraryKind, 'characters' | 'personas'>) {
  const records: readonly { id: string; name: string }[] = library[kind];
  const sorted = sortLibraryRecords(records, kind, library.dates);
  return [
    ...(kind === 'prompts' ? [] : [{ value: '', label: t('character_editor.none_selected') }]),
    ...sorted.map(record => ({ value: record.id, label: record.name })),
  ];
}

export function ChatSetup({ snapshot, library, busy, working, run, sidebar, returnToChat, openLibraryItem, addConnection, leaveGuard }: {
  snapshot: StorySnapshot;
  library: LibrarySnapshot;
  busy: boolean;
  working: boolean;
  run: RunCommand;
  sidebar: ReactNode;
  addConnection: () => void;
  returnToChat: () => void;
  openLibraryItem: (target: LibraryTarget) => void;
  leaveGuard: ReturnType<typeof useEditorLeaveGuard>;
}) {
  useLocale();
  const [baseline, setBaseline] = useState(() => selection(snapshot));
  const [value, setValue] = useState(baseline);
  const [revision, setRevision] = useState(snapshot.revision);
  const numberDraft = useNumberDraft();
  const summariesEnabled = hasPromptMarker(library.prompts.find(prompt => prompt.id === value.promptId), 'summary');
  const mode = activeMemoryMode(value.memoryMode, summariesEnabled, Boolean(value.contextPresetId));
  const dirty = hasLimitDraft(mode, numberDraft.values) || !sameDraftValue(value, baseline);
  useWarnOnEditorLeave(leaveGuard, dirty);
  const reviewMemoryCleanup = useMemoryCleanup(run, snapshot.id);
  const warningTrigger = useRef<HTMLButtonElement>(null);
  const [diagnosticsRetry, setDiagnosticsRetry] = useState(0);
  const diagnosticsKey = JSON.stringify([snapshot.id, snapshot.revision, library.revision, value.promptId, value.characterId, value.personaId, value.lorebookId, diagnosticsRetry]);
  const [draftDiagnostics, setDiagnostics] = useState<{ key: string; warnings: PromptDiagnostic[]; error?: MessageText } | null>(null);
  const saved = selection(snapshot);
  if (!dirty && snapshot.revision > revision) {
    setBaseline(saved);
    setValue(saved);
    setRevision(snapshot.revision);
  }
  const useSavedDiagnostics = saved.promptId === value.promptId
    && saved.characterId === value.characterId && saved.personaId === value.personaId && saved.lorebookId === value.lorebookId;
  const diagnostics = useSavedDiagnostics ? { key: diagnosticsKey, warnings: snapshot.promptDiagnostics } : draftDiagnostics;
  useEffect(() => {
    if (useSavedDiagnostics) return;
    const controller = new AbortController();
    const settings = { ...saved, promptId: value.promptId, characterId: value.characterId, personaId: value.personaId, lorebookId: value.lorebookId };
    void api<PromptDiagnostic[]>(`/chats/${snapshot.id}/prompt-diagnostics`, 'POST', { revision: snapshot.revision, settings }, controller.signal).then(warnings => {
      if (!controller.signal.aborted) setDiagnostics({ key: diagnosticsKey, warnings });
    }).catch(error => {
      if (!controller.signal.aborted) setDiagnostics({ key: diagnosticsKey, warnings: [], error: errorText(error, msg('libraries.could_not_check_prompt_configuration')) });
    });
    return () => controller.abort();
  }, [snapshot.id, snapshot.revision, diagnosticsKey, useSavedDiagnostics]);
  const formId = useId();
  const mounted = useRef(true);
  const submitting = useRef(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const leavingDisabled = busy || saving;
  const fieldsDisabled = leavingDisabled || working;
  const saveButton = useSaveAndExitShortcut();
  const saveDisabled = fieldsDisabled || revision !== snapshot.revision;
  const leaveForStory = (returnFocus?: HTMLElement) => leaveGuard.leave(returnToChat, { returnFocus });
  const connectionId = roleplayConnectionId(value.connectionId);
  const model = library.connections.find(connection => connection.id === connectionId)?.model;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saveDisabled || submitting.current) return;
    const keepOpen = savesInPlace(event);
    if (keepOpen && !dirty) return;
    submitting.current = true;
    setSaving(true);
    try {
      let acceptedRevision: number | undefined;
      const commit = async (memoryImpactToken?: string) => {
        const accepted = await api<{ revision: number }>(`/chats/${snapshot.id}/selections`, 'PUT', { revision, settings: value, memoryImpactToken });
        acceptedRevision = accepted.revision;
      };
      const saved = () => {
        if (!mounted.current) return;
        if (!keepOpen) returnToChat();
        else if (acceptedRevision !== undefined) {
          setBaseline(value);
          setRevision(acceptedRevision);
        }
      };
      if (value.contextPresetId !== (snapshot.settings.contextPresetId ?? null)) {
        await reviewMemoryCleanup({
          path: `/chats/${snapshot.id}/settings/memory-impact`, body: { revision, contextPresetId: value.contextPresetId },
          copy: saveMemoryCleanupCopy(), commit, saved,
        });
      } else if (await run(() => commit())) saved();
    } finally {
      submitting.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  function selector(key: SelectionKey, label: string, options: ReturnType<typeof libraryDropdownOptions>, describedBy?: string) {
    const current = key === 'connectionId' ? connectionId : value[key];
    return <label>{label}<Dropdown aria-label={label} aria-describedby={describedBy} disabled={fieldsDisabled} value={current ?? ''} onChange={selected => {
      setValue(previous => ({ ...previous, [key]: key === 'promptId' ? selected || undefined : selected || null }));
    }} options={options} /></label>;
  }

  const diagnosticsLabel = t('libraries.prompt_configuration_warnings');
  const promptWarnings = diagnostics?.key !== diagnosticsKey || diagnostics.error
    ? <section className="chat-settings-diagnostics" aria-label={diagnosticsLabel}>
        {diagnostics?.key !== diagnosticsKey ? <p className="muted" role="status">{t('libraries.checking_prompt_configuration')}</p> : <ReadFailure message={diagnostics.error ?? ''} label={t('libraries.check_again')}
          retry={() => setDiagnosticsRetry(value => value + 1)} />}
      </section>
    : diagnostics.warnings.length > 0 && <WarningDetails key={diagnosticsKey} quiet triggerRef={warningTrigger}
        label={t('counts.warnings', { count: diagnostics.warnings.length })} title={diagnosticsLabel}>{close => (
        <ul className="warning-messages">{diagnostics.warnings.map(warning => <li key={warning.code}>
          <p>{formatMessage(warning.localized ?? warning.message)}</p>
          {(warning.target !== 'prompts' || value.promptId) && <button type="button" className="secondary" disabled={leavingDisabled} onClick={() => {
            close();
            leaveGuard.leave(() => openLibraryItem({ kind: warning.target, id: warning.itemId }), { returnFocus: warningTrigger.current ?? undefined });
          }}>
            <Icon name="EditOutline" />{t('libraries.edit', { value: warning.target === 'prompts' ? t('interface.prompt_preset') : warning.target === 'characters' ? t('app.character') : t('libraries.lorebook') })}
          </button>}
        </li>)}</ul>
      )}</WarningDetails>;

  return <ChatWorkspace chatTitle={snapshot.settings.title} sidebar={sidebar} returnToChat={leavingDisabled ? undefined : () => leaveForStory()} actions={<>
    <button ref={saveButton} {...actionShortcutProps('S')} type="submit" form={formId} disabled={saveDisabled} aria-label={t('editor_actions.save')} title={t('editor_actions.save')}><Icon name="SaveOutline" /><span>{t('editor_actions.save')}</span></button>
    <button type="button" aria-keyshortcuts="Escape" data-shortcut-hint="Esc" className="secondary" disabled={leavingDisabled} onClick={event => leaveForStory(event.currentTarget)} aria-label={t('character_import.cancel')} title={t('character_import.cancel')}><Icon name="Close" /><span>{t('character_import.cancel')}</span></button>
  </>}>
    <section className="document-panel chat-panel chat-settings-panel" aria-labelledby={`${formId}-heading`}>
      <h1 id={`${formId}-heading`}>{t('app.chat_settings')}</h1>
      <div className="chat-settings-meta small muted">
        <p>{t('chat_setup.scope', { title: snapshot.settings.title })}</p>
        <p role="status"><span style={{ visibility: dirty ? 'visible' : 'hidden' }}>{t('chat_setup.unsaved_changes')}</span></p>
      </div>
      <SaveInPlaceShortcut formId={formId} enabled={!saveDisabled && dirty} />
      <form id={formId} onKeyDown={finishEditorFieldOnEnter} onSubmit={save}>
        {snapshot.revision > revision && <ConditionWarning deferred={leavingDisabled} message={msg('libraries.this_chat_changed_reopen_chat_settings_to')} />}
        <section className="chat-settings-group" aria-labelledby={`${formId}-story`}>
          <h2 id={`${formId}-story`}>{t('app.story')}</h2>
          <div className="form-grid">
            <label>{t('libraries.chat_title')}<input required disabled={fieldsDisabled} maxLength={100} value={value.title} onChange={event => setValue({ ...value, title: event.target.value })} /></label>
            {selector('lorebookId', t('libraries.lorebook'), libraryDropdownOptions(library, 'lorebooks'))}
            {selector('characterId', t('app.character'), characterDropdownOptions(library))}
            {selector('personaId', t('libraries.persona'), personaDropdownOptions(library))}
          </div>
        </section>
        <section className="chat-settings-group" aria-labelledby={`${formId}-generation`}>
          <h2 id={`${formId}-generation`}>{t('chat_setup.generation')}</h2>
          <div className="form-grid">
            <div className="chat-settings-field">
              {selector('connectionId', t('libraries.connection'), libraryDropdownOptions(library, 'connections'), model ? `${formId}-model` : undefined)}
              {model && <small id={`${formId}-model`} className="muted">{t('chat_setup.model', { model })}</small>}
              {library.connections.length === 0 && <button type="button" className="secondary" disabled={fieldsDisabled} onClick={event => {
                leaveGuard.leave(addConnection, { returnFocus: event.currentTarget });
              }}>{t('story_home.add_connection')}</button>}
            </div>
            <div className="chat-settings-field">
              {selector('promptId', t('libraries.prompt_preset'), [
                ...(snapshot.settings.promptId === undefined ? [{ value: '', label: t('chat_setup.inline_prompt') }] : []),
                ...libraryDropdownOptions(library, 'prompts'),
              ])}
              {promptWarnings}
            </div>
          </div>
        </section>
        <section className="chat-settings-group" aria-labelledby={`${formId}-context`}>
          <h2 id={`${formId}-context`}>{t('chat_setup.context')}</h2>
          <div className="memory-settings-fields">
            {selector('contextPresetId', t('libraries.context_preset'), libraryDropdownOptions(library, 'contexts'))}
            <MemoryModeField mode={value.memoryMode ?? 'target'} onChange={memoryMode => setValue({ ...value, memoryMode })}
              disabled={fieldsDisabled} summariesEnabled={summariesEnabled} hasPreset={Boolean(value.contextPresetId)} />
            <NumberDraftContext.Provider value={numberDraft}>
              {mode === 'cache' && <CacheInputLimit value={value.cacheInputLimit} target={value.targetInputTokens} disabled={fieldsDisabled}
                setup={cacheSetup(library, value.connectionId, value.contextPresetId)}
                onChange={cacheInputLimit => setValue({ ...value, cacheInputLimit })} />}
              {mode === 'target' && <label className="memory-number-field">
                <span>{t('libraries.target_input_tokens')}</span>
                <NumberInput draftField="targetInputTokens" required disabled={fieldsDisabled} value={value.targetInputTokens}
                  onChange={targetInputTokens => setValue({ ...value, targetInputTokens })} />
              </label>}
            </NumberDraftContext.Provider>
          </div>
        </section>
      </form>
    </section>
  </ChatWorkspace>;
}
