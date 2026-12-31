import { useRef } from 'react';
import { t, useLocale } from '../../../localization/localization';
import { themeSpeechColor, useTheme } from '../../../styles/theme';
import { ColorPicker } from '../../../ui/controls/ColorPicker';
import type { ChatPreviewAppearance } from '../../../ui/text/ChatTextPreview';

export function SpeechColorSelector({ value, change, appearance, speaker = 'character', disabled = false }: {
  value?: string | null; speaker?: 'character' | 'persona'; appearance: ChatPreviewAppearance;
  change: (value: string | null) => void; disabled?: boolean;
}) {
  useLocale();
  useTheme();
  const pickerTrigger = useRef<HTMLButtonElement>(null);
  const appColor = speaker === 'character' ? appearance.characterSpeechColor : appearance.personaSpeechColor;
  return <fieldset className="full speech-color-selector" aria-label={t("speech_color_selector.speech_color_selection")}>
    <legend>{t("character_editor.speech_color")}</legend>
    <div className="speech-color-controls">
      <ColorPicker label={t("character_editor.speech_color")} speaker={speaker} appearance={appearance}
        value={value ?? appColor ?? themeSpeechColor(speaker)} valueLabel={value == null ? t("chat_appearance_settings.default") : undefined}
        triggerRef={pickerTrigger} onChange={change} disabled={disabled} />
      {value != null && <button type="button" className="quiet" disabled={disabled} onClick={event => {
        if (event.currentTarget === document.activeElement) pickerTrigger.current?.focus({ preventScroll: true });
        change(null);
      }}>{t("speech_color_selector.clear_color")}</button>}
    </div>
  </fieldset>;
}
