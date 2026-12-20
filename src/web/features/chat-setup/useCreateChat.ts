import type { RunCommand } from '../../workspace/sync/useWorkspaceCommands';
import { useRef } from 'react';
import type { createChatSchema } from '../../../shared/library';
import type { z } from 'zod';
import { api } from '../../platform/api';
import { locale } from '../../localization/localization';

export function useCreateChat(
  run: RunCommand,
  created: (id: string, destination: 'story' | 'settings') => void,
) {
  const submitting = useRef(false);
  return async (character: { id: string; name: string }, selections: Pick<z.input<typeof createChatSchema>, 'personaId' | 'connectionId' | 'promptId'>) => {
    if (submitting.current) return;
    submitting.current = true;
    try {
      const settings = { title: character.name.slice(0, 100), characterId: character.id, interfaceLocale: locale(), ...selections };
      const request: { result?: { id: string; connectionId: string | null } } = {};
      const saved = await run(async () => {
        request.result = await api<{ id: string; connectionId: string | null }>('/chats', 'POST', settings);
      });
      if (saved && request.result) created(request.result.id, request.result.connectionId ? 'story' : 'settings');
    } finally {
      submitting.current = false;
    }
  };
}
