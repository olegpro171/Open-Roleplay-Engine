import { applyInstallIcon, applyTheme } from '../../styles/theme';
import { useTextState } from '../../localization/localization';
import { chatBehaviorStatusSchema, type ChatBehaviorStatus } from '../../../shared/chat-behavior';
import { appearanceStatusSchema, defaultAppearance, type AppearanceStatus } from '../../../shared/appearance';
import { chatDefaultsStatusSchema, initialChatDefaults, type ChatDefaultsStatus } from '../../../shared/chat-defaults';
import { useOperatorAutosave } from './OperatorSettings';
import { useLayoutEffect, useState } from 'react';
import { useSettingsAutosave } from '../../workspace/sync/useSettingsAutosave';
import { lanStatusSchema, type LanSettings, type LanStatus } from '../../../shared/lan';

export function useApplicationPreferences() {
  const [appearance, setAppearance] = useState<AppearanceStatus>(() => ({
    revision: 0,
    // Match the document skeleton until the authenticated appearance read completes.
    settings: document.documentElement.hasAttribute('data-hide-story-speaker-names')
      ? { ...defaultAppearance, showSpeakerNames: false } : defaultAppearance,
  }));
  const [appearanceLoaded, setAppearanceLoaded] = useState(false);
  useLayoutEffect(() => { if (appearanceLoaded) applyTheme(appearance.settings.theme); }, [appearanceLoaded, appearance.settings.theme]);
  const installIconTheme = appearance.settings.appIconTheme ?? appearance.settings.theme;
  useLayoutEffect(() => { if (appearanceLoaded) applyInstallIcon(installIconTheme); }, [appearanceLoaded, installIconTheme]);
  const [chatDefaults, setChatDefaults] = useState<ChatDefaultsStatus>(initialChatDefaults);
  const [appearanceError, setAppearanceError] = useTextState(null);
  const [chatBehavior, setChatBehavior] = useState<ChatBehaviorStatus | null>(null);
  const [chatBehaviorError, setChatBehaviorError] = useTextState(null);
  function acceptAppearance(value: AppearanceStatus) {
    setAppearanceLoaded(true);
    setAppearance(current => value.revision >= current.revision ? value : current);
  }
  function acceptBehavior(value: ChatBehaviorStatus) {
    setChatBehavior(current => !current || value.revision >= current.revision ? value : current);
  }
  function acceptDefaults(value: ChatDefaultsStatus) {
    setChatDefaults(current => value.revision >= current.revision ? value : current);
  }

  // Keep settings queues and failed choices through workspace navigation and reopening Settings.
  const appearanceEditor = useSettingsAutosave<AppearanceStatus['settings'], AppearanceStatus>({
    status: appearance, path: '/application/appearance', parse: value => appearanceStatusSchema.parse(value),
    committed: value => { acceptAppearance(value); setAppearanceError(null); },
  });
  const behaviorEditor = useSettingsAutosave<ChatBehaviorStatus['settings'], ChatBehaviorStatus>({
    status: chatBehavior, path: '/application/chat-behavior', parse: value => chatBehaviorStatusSchema.parse(value),
    committed: value => { acceptBehavior(value); setChatBehaviorError(null); },
  });
  const chatDefaultsEditor = useSettingsAutosave<ChatDefaultsStatus['settings'], ChatDefaultsStatus>({
    status: chatDefaults, path: '/application/chat-defaults', parse: value => chatDefaultsStatusSchema.parse(value),
    body: ({ revision, settings: { targetInputTokens, memoryMode, cacheInputLimit } }) => ({ revision, policy: { targetInputTokens, memoryMode, cacheInputLimit } }),
    committed: acceptDefaults,
  });
  const lanEditor = useSettingsAutosave<LanSettings, LanStatus>({
    status: null, path: '/application/lan', parse: value => lanStatusSchema.parse(value),
    body: ({ revision, settings }) => ({ revision, ...settings }),
  });
  const operatorEditor = useOperatorAutosave();
  return {
    appearance, appearanceError, chatBehavior, chatBehaviorError, chatDefaults,
    appearanceEditor, behaviorEditor, chatDefaultsEditor, lanEditor, operatorEditor,
    acceptAppearance, acceptDefaults, acceptBehavior, setAppearanceError, setChatBehaviorError,
  };
}
