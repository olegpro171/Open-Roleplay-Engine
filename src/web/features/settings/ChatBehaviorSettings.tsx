import { NumberInput } from '../../ui/controls/NumberInput';
import { type ChatBehaviorStatus, type EnterKeyBehavior } from '../../../shared/chat-behavior';
import { SettingsSaveStatus, useSettingsState } from '../../workspace/sync/useSettingsAutosave';
import { t, useLocale } from '../../localization/localization';
import { isMacKeyboard } from '../../platform/input/composer-shortcuts';
import type { SettingsAutosave } from '../../workspace/sync/settings-autosave';

export function ChatBehaviorSettings({ autosave }: { autosave: SettingsAutosave<ChatBehaviorStatus['settings'], ChatBehaviorStatus> }) {
  useLocale();
  const { draft, saving, error, lastEdit } = useSettingsState(autosave);
  // The retry controls in Memory share this autosave queue and can outlive that screen.
  const memoryEdit = 'memoryMaxRetries' in lastEdit || 'autoRetryMemory' in lastEdit;
  const feedback = <SettingsSaveStatus saving={saving} error={error} retry={autosave.retry}
    group={memoryEdit ? t('memory.preparation_retries') : undefined} />;
  const mac = isMacKeyboard(navigator);

  const options: { value: EnterKeyBehavior; label: string; help: string }[] = [
    { value: 'ctrl-enter', label: t(mac ? 'chat_behavior.ctrl_enter_mac' : 'chat_behavior.ctrl_enter'), help: t('chat_behavior.ctrl_help') },
    { value: 'enter', label: t('chat_behavior.enter'), help: t('chat_behavior.enter_help') },
    { value: 'button-only', label: t('chat_behavior.button_only'), help: t('chat_behavior.button_help') },
  ];

  return <section className="settings-section" aria-labelledby="chat-behavior-heading">
    <h3 id="chat-behavior-heading">{t('chat_behavior.heading')}</h3>
    <div className="settings-rows">
      {memoryEdit && feedback}
      <fieldset className="settings-row chat-behavior-options" disabled={!draft} aria-labelledby="enter-key-heading">
        <h4 id="enter-key-heading">{t('chat_behavior.enter_key')}</h4>
        {options.map(option => <label className="radio-option" key={option.value}>
          <input type="radio" name="enter-key-behavior" value={option.value} checked={draft?.enterKeyBehavior === option.value}
            onChange={() => autosave.update({ enterKeyBehavior: option.value })} />
          <span>{option.label}<small>{option.help}</small></span>
        </label>)}
        {'enterKeyBehavior' in lastEdit && feedback}
      </fieldset>
      <fieldset disabled={!draft} className="settings-row settings-token-count" aria-labelledby="input-target-heading">
        <h4 id="input-target-heading">{t('chat_behavior.input_target')}</h4>
        <label className="checkbox"><input type="checkbox" checked={draft?.allowInputOvershoot ?? true}
          onChange={event => autosave.update({ allowInputOvershoot: event.target.checked })} />{t('chat_behavior.allow_input_overshoot')}</label>
        {'allowInputOvershoot' in lastEdit && feedback}
        <NumberInput integerHint={t('chat_behavior.whole_token_count')} autosaveLabel={t('chat_behavior.maximum_overshoot_tokens')} className="settings-number" required min={0} max={Number.MAX_SAFE_INTEGER}
          disabled={!draft?.allowInputOvershoot} value={draft?.maximumOvershootTokens ?? 100}
          onChange={value => { if (Number.isSafeInteger(value) && value >= 0) autosave.update({ maximumOvershootTokens: value }); }} />
        {'maximumOvershootTokens' in lastEdit && feedback}
        <p className="field-help small muted">{t('chat_behavior.overshoot_help')}</p>
      </fieldset>
    </div>
  </section>;
}
