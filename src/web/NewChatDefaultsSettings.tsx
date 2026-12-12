import { chatDefaultPolicySchema, defaultChatPolicy, type ChatDefaultsStatus } from '../shared/chat-defaults';
import { memoryModeSchema } from '../shared/memory-mode';
import { Dropdown, NumberInput } from './Controls';
import { CacheInputLimit, memoryModeLabels } from './MemoryModeField';
import { t, useLocale } from './localization';
import type { SettingsAutosave } from './settings-autosave';
import { SettingsSaveStatus, useSettingsState } from './useSettingsAutosave';

export function NewChatDefaultsSettings({ autosave }: {
  autosave: SettingsAutosave<ChatDefaultsStatus['settings'], ChatDefaultsStatus>;
}) {
  useLocale();
  const { draft, saving, error } = useSettingsState(autosave);

  return <section className="settings-section" aria-labelledby="chat-defaults-heading">
    <h3 id="chat-defaults-heading">{t('chat_defaults.heading')}</h3>
    <p className="field-help small muted">{t('chat_defaults.help')}</p>
    <SettingsSaveStatus saving={saving} error={error} retry={autosave.retry} />
    <div className="settings-rows">
      <div className="settings-row">
        <NumberInput autosaveLabel={t('libraries.target_input_tokens')} className="settings-number" value={draft?.targetInputTokens ?? defaultChatPolicy.targetInputTokens}
          disabled={!draft} required onChange={targetInputTokens => {
            if (chatDefaultPolicySchema.shape.targetInputTokens.safeParse(targetInputTokens).success) autosave.update({ targetInputTokens });
          }} />
      </div>
      <div className="settings-row">
        <div className="settings-field">
          <span>{t('memory.mode')}</span>
          <Dropdown aria-label={t('memory.mode')} aria-describedby="chat-defaults-mode-help"
            value={draft?.memoryMode ?? defaultChatPolicy.memoryMode} disabled={!draft}
            options={memoryModeSchema.options.map(value => ({ value, label: t(memoryModeLabels[value]) }))}
            onChange={value => {
              const mode = memoryModeSchema.safeParse(value);
              if (mode.success) autosave.update({ memoryMode: mode.data });
            }} />
        </div>
        <p id="chat-defaults-mode-help" className="field-help small muted">{t('chat_defaults.mode_help')}</p>
      </div>
      {draft?.memoryMode === 'cache' && <div className="settings-row">
        <CacheInputLimit autosave value={draft.cacheInputLimit} target={draft.targetInputTokens}
          onChange={cacheInputLimit => autosave.update({ cacheInputLimit })} />
      </div>}
    </div>
  </section>;
}
