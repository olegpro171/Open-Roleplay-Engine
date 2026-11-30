import { useRef } from 'react';
import { defaultChatInputTarget } from '../shared/chat-defaults';
import type { createChatSchema } from '../shared/library';
import type { z } from 'zod';
import { api } from './api';

export function useCreateChat(
  run: (action: () => Promise<unknown>) => Promise<boolean>,
  created: (id: string, destination: 'story' | 'settings') => void,
) {
  const submitting = useRef(false);
  return async (character: { id: string; name: string }, selections: Pick<z.input<typeof createChatSchema>, 'personaId' | 'connectionId' | 'promptId'>) => {
    if (submitting.current) return;
    submitting.current = true;
    try {
      const settings = { title: character.name.slice(0, 100), targetInputTokens: defaultChatInputTarget, characterId: character.id, ...selections };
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
