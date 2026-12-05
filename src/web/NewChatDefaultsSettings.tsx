import type { ReactNode } from 'react';
import { chatDefaultPolicySchema, defaultChatPolicy, type ChatDefaultsStatus } from '../shared/chat-defaults';
import { memoryModeSchema } from '../shared/memory-mode';
import { Dropdown, NumberInput } from './Controls';
import { t, useLocale } from './localization';
import type { SettingsAutosave } from './settings-autosave';
import { SettingsSaveStatus, useSettingsState } from './useSettingsAutosave';

export function NewChatDefaultsSettings({ autosave, children }: {
  autosave: SettingsAutosave<ChatDefaultsStatus['settings'], ChatDefaultsStatus>;
  children?: ReactNode;
}) {
  useLocale();
  const { draft, saving, error } = useSettingsState(autosave);

  return <section className="settings-section" aria-labelledby="chat-defaults-heading">
    <h2 id="chat-defaults-heading" tabIndex={-1}>{t('chat_defaults.heading')}</h2>
    <p className="field-help small muted">{t('chat_defaults.help')}</p>
    <SettingsSaveStatus saving={saving} error={error} retry={autosave.retry} />
    <div className="settings-rows">
      <div className="settings-row">
        <label>{t('libraries.target_input_tokens')}
          <NumberInput className="settings-number" value={draft?.targetInputTokens ?? defaultChatPolicy.targetInputTokens}
            disabled={!draft} required onChange={targetInputTokens => {
              if (chatDefaultPolicySchema.shape.targetInputTokens.safeParse(targetInputTokens).success) autosave.update({ targetInputTokens });
            }} />
        </label>
      </div>
      <div className="settings-row">
        <div className="settings-field">
          <span>{t('memory.mode')}</span>
          <Dropdown aria-label={t('memory.mode')} aria-describedby="chat-defaults-mode-help"
            value={draft?.memoryMode ?? defaultChatPolicy.memoryMode} disabled={!draft}
            options={memoryModeSchema.options.map(value => ({ value, label: t(value === 'target' ? 'memory.target' : 'memory.maximum') }))}
            onChange={value => {
              const mode = memoryModeSchema.safeParse(value);
              if (mode.success) autosave.update({ memoryMode: mode.data });
            }} />
        </div>
        <p id="chat-defaults-mode-help" className="field-help small muted">{t('chat_defaults.mode_help')}</p>
      </div>
    </div>
    {children}
  </section>;
}
