import { NumberInput } from '../../ui/controls/NumberInput';
import { chatDefaultPolicySchema, defaultChatPolicy, type ChatDefaultsStatus } from '../../../shared/chat-defaults';
import { memoryModeSchema } from '../../../shared/memory-mode';
import { Dropdown } from '../../ui/controls/Dropdown';
import { CacheInputLimit, memoryModeHelp, memoryModeLabels } from '../../workspace/context/MemoryModeField';
import { t, useLocale } from '../../localization/localization';
import type { SettingsAutosave } from '../../workspace/sync/settings-autosave';
import { SettingsSaveStatus, useSettingsState } from '../../workspace/sync/useSettingsAutosave';

export function NewChatDefaultsSettings({ autosave }: {
  autosave: SettingsAutosave<ChatDefaultsStatus['settings'], ChatDefaultsStatus>;
}) {
  useLocale();
  const { draft, saving, error, lastEdit } = useSettingsState(autosave);
  const feedback = <SettingsSaveStatus saving={saving} error={error} retry={autosave.retry} />;
  const mode = draft?.memoryMode ?? defaultChatPolicy.memoryMode;

  return <section className="settings-section" aria-labelledby="chat-defaults-heading">
    <h3 id="chat-defaults-heading">{t('chat_defaults.heading')}</h3>
    <p className="field-help small muted">{t('chat_defaults.help')}</p>
    <div className="settings-rows">
      <div className="settings-row settings-token-count">
        <NumberInput autosaveLabel={t('libraries.target_input_tokens')} aria-describedby={mode !== 'target' ? 'chat-defaults-target-help' : undefined} value={draft?.targetInputTokens ?? defaultChatPolicy.targetInputTokens}
          disabled={!draft} required onChange={targetInputTokens => {
            if (chatDefaultPolicySchema.shape.targetInputTokens.safeParse(targetInputTokens).success) autosave.update({ targetInputTokens });
          }} />
        {'targetInputTokens' in lastEdit && feedback}
        {mode !== 'target' && <p id="chat-defaults-target-help" className="field-help small muted">{t('chat_defaults.mode_help')}</p>}
      </div>
      <div className="settings-row">
        <div className="settings-field">
          <span>{t('memory.mode')}</span>
          <Dropdown aria-label={t('memory.mode')} aria-describedby="chat-defaults-mode-help"
            value={mode} disabled={!draft}
            options={memoryModeSchema.options.map(value => ({ value, label: t(memoryModeLabels[value]), description: t(`chat_defaults.${value}_option`) }))}
            onChange={value => {
              const parsed = memoryModeSchema.safeParse(value);
              if (parsed.success) autosave.update({ memoryMode: parsed.data });
            }} />
        </div>
        {'memoryMode' in lastEdit && feedback}
        <p id="chat-defaults-mode-help" className="field-help small muted">{t(mode === 'cache' ? 'chat_defaults.cache_help' : memoryModeHelp[mode])}</p>
      </div>
      {draft?.memoryMode === 'cache' && <div className="settings-row">
        <CacheInputLimit autosave value={draft.cacheInputLimit} target={draft.targetInputTokens}
          onChange={cacheInputLimit => autosave.update({ cacheInputLimit })} />
        {'cacheInputLimit' in lastEdit && feedback}
      </div>}
    </div>
  </section>;
}
