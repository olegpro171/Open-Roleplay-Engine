import { useEffect, useState } from 'react';
import { z } from 'zod';
import { regenerateSchema } from '../shared/contracts';
import { api } from './api';
import { stagedCommand } from './staged-command';
import { newId } from './uuid';

const commandSchema = regenerateSchema.extend({ turnId: z.string().min(1).max(100) });

const preferenceKey = 'roleplay-regenerate-include-previous-swipes';
function readPreference() {
  try { return localStorage.getItem(preferenceKey) !== 'false'; }
  catch { return true; }
}

export function usePreviousSwipesPreference() {
  const [include, setInclude] = useState(readPreference);
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === preferenceKey || event.key === null) setInclude(readPreference());
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  function change(value: boolean) {
    setInclude(value);
    try { localStorage.setItem(preferenceKey, String(value)); } catch { /* The preference still applies in this tab. */ }
  }
  return { includePreviousSwipes: include, setIncludePreviousSwipes: change };
}

export function regenerateResponse(chatId: string, turnId: string, revision: number, includePreviousSwipes: boolean, input?: string) {
  const guidance = input?.trim() ? input : undefined;
  return stagedCommand('regenerate', chatId, commandSchema, () => ({ turnId, revision, requestId: newId(), guidance, includePreviousSwipes }), command =>
    api(`/chats/${encodeURIComponent(chatId)}/turns/${encodeURIComponent(turnId)}/regenerate`, 'POST',
      { revision: command.revision, requestId: command.requestId, guidance: command.guidance, includePreviousSwipes: command.includePreviousSwipes }),
    command => command.turnId === turnId && command.guidance === guidance && (command.includePreviousSwipes ?? true) === includePreviousSwipes);
}
