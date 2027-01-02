import { NumberDraftContext, NumberInput, useNumberDraft } from '../../ui/controls/NumberInput';
import { type ChatBehaviorStatus, defaultChatBehavior } from '../../../shared/chat-behavior';
import type { SettingsAutosave } from '../../workspace/sync/settings-autosave';
import type { RunCommand } from '../../workspace/sync/useWorkspaceCommands';
import { flushSync } from 'react-dom';
import { activeMemoryMode } from '../../../shared/memory-mode';
import { CacheInputLimit, cacheSetup, hasLimitDraft, MemoryModeField } from '../../workspace/context/MemoryModeField';
import { sortLibraryRecords } from '../../workspace/library/library-sorting';
import { t, useLocale } from '../../localization/localization';
import { saveMemoryCleanupCopy, useMemoryCleanup } from '../../workspace/context/MemoryCleanupReview';
import { useId, useRef, useState } from 'react';
import type { MemorySnapshot } from '../../../shared/contracts';
import type { WorkspaceLibrary } from '../../../shared/library';
import { api } from '../../platform/api';
import { Dropdown } from '../../ui/controls/Dropdown';
import { Icon } from '../../ui/Icon';
import { SettingsSaveStatus, useSettingsState } from '../../workspace/sync/useSettingsAutosave';

export type MemoryBehavior = SettingsAutosave<ChatBehaviorStatus['settings'], ChatBehaviorStatus>;

// Keep each local choice until the saved value catches up or the owner reverts it.
function useMemorySetting<T>(saved: T) {
  const [override, setOverride] = useState<T>();
  if (override !== undefined && override === saved) setOverride(undefined);
  return [override === undefined ? saved : override, (value: T) => setOverride(value === saved ? undefined : value)] as const;
}

export function useMemorySettings(snapshot: MemorySnapshot, behavior: MemoryBehavior, run: RunCommand) {
  const reviewMemoryCleanup = useMemoryCleanup(run, snapshot.id);
  const retryHelpId = useId();
  const retryControls = useRef<HTMLFieldSetElement>(null);
  const retrySettings = useSettingsState(behavior);
  const autoRetry = retrySettings.draft?.autoRetryMemory ?? true;
  const maxRetries = retrySettings.draft?.memoryMaxRetries ?? defaultChatBehavior.memoryMaxRetries;
  const retrySettingsUnavailable = !retrySettings.draft || retrySettings.saving || Boolean(retrySettings.error);
  const numberDraft = useNumberDraft();
  const savedPresetId = snapshot.settings.contextPresetId;
  const savedMode = snapshot.settings.memoryMode ?? 'target';
  const [mode, setMode] = useMemorySetting(savedMode);
  const [presetId, setPresetId] = useMemorySetting(savedPresetId ?? '');
  const [target, setTarget] = useMemorySetting(snapshot.settings.targetInputTokens);
  const [cacheLimit, setCacheLimit] = useMemorySetting(snapshot.settings.cacheInputLimit ?? null);
  const summariesEnabled = snapshot.summariesEnabled;
  const draftMode = activeMemoryMode(mode, summariesEnabled, Boolean(presetId));
  const unsavedSettings = hasLimitDraft(draftMode, numberDraft.values) || mode !== savedMode || presetId !== (savedPresetId ?? '')
    || target !== snapshot.settings.targetInputTokens || cacheLimit !== (snapshot.settings.cacheInputLimit ?? null);

  function validateRetry(showSettings: () => void) {
    if (retrySettingsUnavailable) return false;
    const input = retryControls.current?.querySelector<HTMLInputElement>('input[required]');
    if (autoRetry && input && !input.validity.valid) {
      flushSync(showSettings);
      input.reportValidity();
      return false;
    }
    return true;
  }

  function saveMemorySettings() {
    const { id, revision } = snapshot;
    const contextPresetId = presetId || null;
    const settings = { title: snapshot.settings.title, memoryMode: mode, targetInputTokens: target, cacheInputLimit: cacheLimit ?? undefined,
      connectionId: snapshot.settings.connectionId,
      promptId: snapshot.settings.promptId, characterId: snapshot.settings.characterId ?? null,
      personaId: snapshot.settings.personaId ?? null, contextPresetId };
    const commit = (memoryImpactToken?: string) => api(`/chats/${id}/selections`, 'PUT', { revision, settings, memoryImpactToken });
    if (contextPresetId !== (savedPresetId ?? null)) {
      void reviewMemoryCleanup({
        path: `/chats/${id}/settings/memory-impact`, body: { revision, contextPresetId },
        copy: saveMemoryCleanupCopy(), commit,
      });
    } else void run(() => commit());
  }

  return {
    savedPresetId, mode, setMode, presetId, setPresetId, target, setTarget, cacheLimit, setCacheLimit,
    draftMode, unsavedSettings, numberDraft, saveMemorySettings, summariesEnabled, connectionId: snapshot.settings.connectionId,
    canEditPreset: Boolean(snapshot.context.preset), retrySettings, retrySettingsUnavailable, behavior, autoRetry,
    maxRetries, retryControls, retryHelpId, validateRetry,
  };
}

export function MemorySettings({ settings, library, locked, editPreset }: {
  settings: ReturnType<typeof useMemorySettings>;
  library: WorkspaceLibrary;
  locked: boolean;
  editPreset: (id: string) => void;
}) {
  useLocale();
  const {
    savedPresetId, mode, setMode, presetId, setPresetId, target, setTarget, cacheLimit, setCacheLimit,
    draftMode, unsavedSettings, numberDraft, saveMemorySettings, summariesEnabled, connectionId, canEditPreset,
    retrySettings, behavior, autoRetry, maxRetries, retryControls, retryHelpId,
  } = settings;
  const atRetryLimit = autoRetry && 'memoryMaxRetries' in retrySettings.lastEdit;
  const memoryEdit = atRetryLimit || 'autoRetryMemory' in retrySettings.lastEdit;
  const feedback = <SettingsSaveStatus saving={retrySettings.saving} error={retrySettings.error} retry={behavior.retry}
    group={memoryEdit ? undefined : t('chat_behavior.heading')} />;
  return <div className="memory-configuration">
    <form className="memory-selection" onSubmit={e => { e.preventDefault(); if (!locked && unsavedSettings) saveMemorySettings(); }}>
      <fieldset disabled={locked}>
        <legend className="sr-only">{t('memory.preparation_settings')}</legend>
        <p className="small muted">{t('memory.settings_scope')}</p>
        <div className="memory-settings-fields">
          <div className="memory-preset-row">
            <label>
              <span>{t("libraries.context_preset")}</span>
              <Dropdown aria-label={t("libraries.context_preset")} value={presetId} onChange={setPresetId} options={[
                { value: '', label: t("memory.no_context_preset") },
                ...sortLibraryRecords(library.contexts, 'contexts', library.dates).map(item => ({ value: item.id, label: item.name })),
              ]} />
            </label>
            {canEditPreset && savedPresetId && summariesEnabled &&
              <button type="button" className="quiet text-link memory-edit-preset" disabled={unsavedSettings} onClick={() => editPreset(savedPresetId)}>
                <Icon name="EditOutline" />{t("memory.edit_context_preset")}
              </button>}
          </div>
          <MemoryModeField mode={mode} onChange={setMode} summariesEnabled={summariesEnabled} hasPreset={Boolean(presetId)} />
          <NumberDraftContext.Provider value={numberDraft}>
            {draftMode === 'cache' && <CacheInputLimit value={cacheLimit ?? undefined} target={target}
              setup={cacheSetup(library, connectionId, presetId)} onChange={value => setCacheLimit(value ?? null)} />}
            {draftMode === 'target' && <label className="memory-number-field">
              <span>{t("app.input_target")}</span>
              <NumberInput draftField="targetInputTokens" required value={target} onChange={setTarget} />
            </label>}
          </NumberDraftContext.Provider>
          <button type="submit" className="secondary memory-save-settings" disabled={!unsavedSettings}>{t("editor_actions.save")}</button>
        </div>
      </fieldset>
    </form>
    {summariesEnabled && <div className="memory-retry-section">
      <fieldset ref={retryControls} disabled={locked || !retrySettings.draft}>
        <legend>{t("memory.preparation_retries")}</legend>
        <div className="summary-retry-controls settings-update">
          <small className="muted">{t('memory.retry_scope')}</small>
          <label className="checkbox">
            <input type="checkbox" checked={autoRetry} onChange={event => behavior.update({ autoRetryMemory: event.target.checked })} />
            <span>{t("memory.auto_retry_failed_or_refused_requests")}</span>
          </label>
          {!atRetryLimit && feedback}
          {autoRetry && <>
            <label className="memory-number-field">
              <span>{t("memory.maximum_retries")}</span>
              <NumberInput required min={0} max={Number.MAX_SAFE_INTEGER} aria-describedby={retryHelpId} value={maxRetries}
                onChange={value => { if (Number.isSafeInteger(value) && value >= 0) behavior.update({ memoryMaxRetries: value }); }} />
            </label>
            {atRetryLimit && feedback}
            <small id={retryHelpId} className="muted">{t("memory.retries_after_the_initial_attempt_per_request", {
              defaultRetries: defaultChatBehavior.memoryMaxRetries,
            })}</small>
          </>}
        </div>
      </fieldset>
    </div>}
  </div>;
}
