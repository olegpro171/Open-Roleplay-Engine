import type { ChatBehaviorStatus } from '../../../shared/chat-behavior';
import type { SettingsAutosave } from '../../workspace/sync/settings-autosave';

export type Run = (action: () => Promise<unknown>) => Promise<boolean>;
export type MemoryBehavior = SettingsAutosave<ChatBehaviorStatus['settings'], ChatBehaviorStatus>;
