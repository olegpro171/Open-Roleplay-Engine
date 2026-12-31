import { RangeSlider, RangeTicks } from '../../ui/controls/RangeSlider';
import { useId, useRef, type ReactNode, type CSSProperties } from 'react';
import { t, useLocale } from '../../localization/localization';
import { chatColumnWidth, chatTextScales, chatTextScaleSchema, defaultAppearance, themeSchema, type Appearance, type AppearanceStatus, type Theme } from '../../../shared/appearance';
import type { MessageKey } from '../../../shared/localization';
import { SettingsSaveStatus, useSettingsState } from '../../workspace/sync/useSettingsAutosave';
import { ChatTextPreview, type ChatPreviewAppearance } from '../../ui/text/ChatTextPreview';
import { Dropdown } from '../../ui/controls/Dropdown';
import { themeSpeechColor, useTheme } from '../../styles/theme';
import { ColorPicker } from '../../ui/controls/ColorPicker';
import type { SettingsAutosave } from '../../workspace/sync/settings-autosave';

const themeLabels: Record<Theme, MessageKey> = {
  dark: 'appearance.dark',
  light: 'appearance.light',
  'midnight-black': 'appearance.midnight_black',
  porcelain: 'appearance.porcelain',
};

const minTextScale = chatTextScales[0];
const maxTextScale = chatTextScales[chatTextScales.length - 1];
const textScaleStep = chatTextScales[1] - minTextScale;

const defaultSpeechColorLabels = {
  character: {
    field: 'chat_appearance_settings.character_speech_color',
    picker: 'chat_appearance_settings.default_character_speech_color',
    reset: 'appearance.use_theme_character_color',
  },
  persona: {
    field: 'chat_appearance_settings.persona_speech_color',
    picker: 'chat_appearance_settings.default_persona_speech_color',
    reset: 'appearance.use_theme_persona_color',
  },
} as const;

function DefaultSpeechColor({ speaker, appearance, onChange, feedback }: {
  feedback: ReactNode;
  speaker: 'character' | 'persona'; onChange: (value: string | null) => void;
  appearance: ChatPreviewAppearance;
}) {
  const labels = defaultSpeechColorLabels[speaker];
  const value = speaker === 'character' ? appearance.characterSpeechColor : appearance.personaSpeechColor;
  const statusId = useId();
  const pickerTrigger = useRef<HTMLButtonElement>(null);

  return <div className="speech-color-default">
    <span className="speech-color-label">{t(labels.field)}</span>
    <div className="speech-color-default-controls">
      <ColorPicker instant feedback={feedback} label={t(labels.picker)} speaker={speaker} appearance={appearance}
        value={value ?? themeSpeechColor(speaker)} onChange={onChange}
        triggerRef={pickerTrigger} describedBy={value === null ? statusId : undefined} />
      {value === null ? <small id={statusId} className="muted">{t('appearance.using_theme_color')}</small>
        : <button type="button" className="quiet" aria-label={t(labels.reset)} onClick={event => {
          if (event.currentTarget === document.activeElement) pickerTrigger.current?.focus({ preventScroll: true });
          onChange(null);
        }}>{t('appearance.restore_theme_color')}</button>}
    </div>
  </div>;
}

type AppearanceProps = {
  autosave: SettingsAutosave<Appearance, AppearanceStatus>;
  update: <K extends keyof Appearance>(field: K, value: Appearance[K]) => void;
  feedbackField: keyof Appearance;
};

export function InterfaceAppearanceSettings({ autosave, update, feedbackField }: AppearanceProps) {
  useLocale();
  const theme = useTheme();
  const { draft, status, saving, error } = useSettingsState(autosave);
  if (!draft) return null;
  return <>
    <div className="settings-row">
      <label className="settings-field">{t('appearance.theme')}<Dropdown aria-label={t('appearance.theme')} value={draft.theme} onChange={value => update('theme', themeSchema.parse(value))}
        options={themeSchema.options.map(value => ({ value, label: t(themeLabels[value]) }))} /></label>
      {feedbackField === 'theme' && <SettingsSaveStatus saving={saving} error={error} retry={autosave.retry} />}
      <p className="field-help small muted">{t('appearance.theme_help')}</p>
      <label className="checkbox"><input type="checkbox" checked={draft.appIconTheme === null} onChange={event => {
        update('appIconTheme', event.target.checked ? null : (status?.settings.appIconTheme ?? theme));
      }} />{t('appearance.update_app_icon_with_theme')}</label>
      {feedbackField === 'appIconTheme' && <SettingsSaveStatus saving={saving} error={error} retry={autosave.retry} />}
    </div>
  </>;
}

export function ChatAppearanceSettings({ autosave, update, feedbackField }: AppearanceProps) {
  useLocale();
  const { draft, saving, error } = useSettingsState(autosave);
  if (!draft) return null;

  const feedback = <SettingsSaveStatus saving={saving} error={error} retry={autosave.retry} />;
  return <section className="settings-section" aria-labelledby="chat-appearance-heading">
    <h3 id="chat-appearance-heading">{t("application_settings.chat_appearance")}</h3>
    <div className="settings-rows">
      <div className="settings-row">
        <label htmlFor="chat-text-scale"><span>{t("chat_appearance_settings.chat_text_size")}<span aria-hidden="true"> {draft.chatTextScale}%</span></span></label>
        <p className="small muted" id="chat-text-scale-help">{t("chat_appearance_settings.adjust_message_text_independently_of_the_rest")}</p>
        <div className="range-field">
          <RangeSlider id="chat-text-scale" min={minTextScale} max={maxTextScale} step={textScaleStep} value={draft.chatTextScale}
            aria-describedby="chat-text-scale-help chat-text-scale-default" aria-valuetext={`${draft.chatTextScale}%`}
            onChange={event => {
              const chatTextScale = chatTextScaleSchema.parse(Number(event.target.value));
              update('chatTextScale', chatTextScale);
            }} />
          <RangeTicks stops={chatTextScales} label={stop => `${stop}%`} defaultStop={{
            id: 'chat-text-scale-default', value: defaultAppearance.chatTextScale,
            label: t('controls.range_default_percent', { value: defaultAppearance.chatTextScale }),
          }} />
        </div>
        {feedbackField === 'chatTextScale' && feedback}
      </div>
      <div className="settings-row">
        <label htmlFor="chat-column-width"><span>{t('chat_appearance_settings.column_width')}<span aria-hidden="true"> {t('chat_appearance_settings.width_px', { value: draft.chatColumnWidth })}</span></span></label>
        <p className="small muted" id="chat-column-width-help">{t('chat_appearance_settings.column_width_help')}</p>
        <div className="range-field">
          <RangeSlider id="chat-column-width" {...chatColumnWidth} value={draft.chatColumnWidth}
            aria-describedby="chat-column-width-help chat-column-width-default"
            aria-valuetext={t('chat_appearance_settings.width_px', { value: draft.chatColumnWidth })}
            onChange={event => update('chatColumnWidth', event.target.valueAsNumber)} />
          <RangeTicks stops={[chatColumnWidth.min, (chatColumnWidth.min + chatColumnWidth.max) / 2, chatColumnWidth.max]}
            label={value => value === chatColumnWidth.min ? t('chat_appearance_settings.width_px', { value }) : undefined}
            defaultStop={{ id: 'chat-column-width-default', value: defaultAppearance.chatColumnWidth,
              label: t('chat_appearance_settings.width_default', { value: defaultAppearance.chatColumnWidth }) }} />
        </div>
        {feedbackField === 'chatColumnWidth' && feedback}
        <div className="chat-column-preview" style={{ '--preview-column-width': `${draft.chatColumnWidth}px` } as CSSProperties}>
          <div className="chat-sample-column"><ChatTextPreview {...draft} readingSample /></div>
        </div>
      </div>
      <div className="settings-row">
        <label className="checkbox"><input type="checkbox" checked={draft.showSpeakerNames} onChange={event => {
          update('showSpeakerNames', event.target.checked);
        }} />{t('chat_appearance_settings.show_speaker_names')}</label>
        {feedbackField === 'showSpeakerNames' && feedback}
      </div>
      <div className="settings-row">
        <label className="checkbox"><input type="checkbox" checked={draft.displayCharacterPicture} onChange={event => {
          update('displayCharacterPicture', event.target.checked);
        }} />{t("chat_appearance_settings.display_character_picture")}</label>
        {feedbackField === 'displayCharacterPicture' && feedback}
      </div>
      <div className="settings-row">
        <label className="checkbox"><input type="checkbox" checked={draft.showReasoningDuringGeneration} aria-describedby="show-reasoning-help" onChange={event => {
          update('showReasoningDuringGeneration', event.target.checked);
        }} />{t("chat_appearance_settings.show_reasoning_during_generation")}</label>
        <p className="field-help small muted" id="show-reasoning-help">{t("chat_appearance_settings.show_reasoning_help")}</p>
        {feedbackField === 'showReasoningDuringGeneration' && feedback}
      </div>
      <div className="settings-row">
        <label className="checkbox"><input type="checkbox" checked={draft.showTurnTokenUsage} onChange={event => {
          update('showTurnTokenUsage', event.target.checked);
        }} />{t('chat_appearance_settings.show_turn_token_usage')}</label>
        {feedbackField === 'showTurnTokenUsage' && feedback}
      </div>
      <fieldset className="settings-row" aria-labelledby="default-speech-colors-heading">
        <h4 id="default-speech-colors-heading">{t("chat_appearance_settings.default_speech_colors")}</h4>
        <div className="speech-color-defaults">
          <DefaultSpeechColor speaker="character" appearance={draft} feedback={feedbackField === 'characterSpeechColor' && feedback}
            onChange={characterSpeechColor => update('characterSpeechColor', characterSpeechColor)} />
          <DefaultSpeechColor speaker="persona" appearance={draft} feedback={feedbackField === 'personaSpeechColor' && feedback}
            onChange={personaSpeechColor => update('personaSpeechColor', personaSpeechColor)} />
        </div>
      </fieldset>
    </div>
  </section>;
}
