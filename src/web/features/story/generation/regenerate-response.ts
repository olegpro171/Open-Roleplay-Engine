import { z } from 'zod';
import { regenerateSchema } from '../../../../shared/contracts';
import { api } from '../../../platform/api';
import { stagedCommand } from '../../../workspace/sync/staged-command';
import { useBrowserBooleanPreference } from '../../../platform/useBrowserBooleanPreference';
import { newId } from '../../../platform/uuid';

const commandSchema = regenerateSchema.extend({ turnId: z.string().min(1).max(100) });

export function usePreviousSwipesPreference() {
  const [includePreviousSwipes, setIncludePreviousSwipes] = useBrowserBooleanPreference('roleplay-regenerate-include-previous-swipes', true);
  return { includePreviousSwipes, setIncludePreviousSwipes };
}

export function regenerateResponse(chatId: string, turnId: string, revision: number, includePreviousSwipes: boolean, input?: string) {
  const guidance = input?.trim() ? input : undefined;
  return stagedCommand('regenerate', chatId, commandSchema, () => ({ turnId, revision, requestId: newId(), guidance, includePreviousSwipes }), command =>
    api(`/chats/${encodeURIComponent(chatId)}/turns/${encodeURIComponent(turnId)}/regenerate`, 'POST',
      { revision: command.revision, requestId: command.requestId, guidance: command.guidance, includePreviousSwipes: command.includePreviousSwipes }),
    command => command.turnId === turnId && command.guidance === guidance && (command.includePreviousSwipes ?? true) === includePreviousSwipes);
}
