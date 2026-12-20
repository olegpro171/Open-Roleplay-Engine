import type { Appearance } from '../../../shared/appearance';
import { ChatMarkdown } from './ChatMarkdown';
import { ChatMessage } from './ChatMessage';
import { t, useLocale } from '../../localization/localization';

export type ChatPreviewAppearance = Pick<Appearance, 'chatTextScale' | 'characterSpeechColor' | 'personaSpeechColor'>;

export function ChatTextPreview({ chatTextScale, characterSpeechColor, personaSpeechColor, readingSample, showSpeakerNames = true }:
  ChatPreviewAppearance & { readingSample?: boolean; showSpeakerNames?: boolean }) {
  useLocale();
  return <div className="chat-text-preview" role="region" aria-label={t('chat_appearance_settings.chat_text_preview')}>
    <ChatMessage role="user" speaker={showSpeakerNames ? t('app.you') : null}>
      <div className="prose">
        <ChatMarkdown text={t(readingSample ? 'chat_appearance_settings.reading_prompt' : 'chat_appearance_settings.preview_user_message')} textScale={chatTextScale}
          speechColor={personaSpeechColor ?? 'var(--speech-persona)'} />
      </div>
    </ChatMessage>
    <ChatMessage role="assistant" speaker={showSpeakerNames ? t('app.character') : null}>
      <div className="prose">
        <ChatMarkdown text={t(readingSample ? 'chat_appearance_settings.reading_sample' : 'chat_appearance_settings.preview_assistant_message')} textScale={chatTextScale}
          speechColor={characterSpeechColor ?? 'var(--speech-character)'} />
      </div>
    </ChatMessage>
  </div>;
}
