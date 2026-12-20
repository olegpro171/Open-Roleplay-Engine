import { readBranchSelections, storeBranchSelection } from './chat-selection';
import { useRef, useState } from 'react';
import type { StorySnapshot } from '../../shared/transcript';

function lastChat() {
  try { return localStorage.getItem('roleplay-chat') || null; }
  catch { return null; }
}
function rememberChat(id: string | null) {
  try {
    // An explicit close must survive reloads, even with saved chats available.
    localStorage.setItem('roleplay-chat', id ?? '');
  } catch { /* Selection is optional; the composer separately reports draft storage failures. */ }
}

export function useBranchSelection() {
  const [chatId, setChatId] = useState<string | null>(lastChat);
  const [branchSelections, setBranchSelections] = useState(readBranchSelections);
  const selectedChat = useRef(chatId);
  selectedChat.current = chatId;

  function select(id: string | null) {
    selectedChat.current = id;
    rememberChat(id);
    setChatId(id);
  }

  function forgetMissing(requested: string) {
    if (selectedChat.current !== requested) return;
    selectedChat.current = null;
    setChatId(null);
    // Another browser tab may have chosen a different chat in the meantime.
    if (lastChat() === requested) rememberChat(null);
  }

  function rememberBranch({ groupId, id }: Pick<StorySnapshot, 'groupId' | 'id'>) {
    const group = groupId ?? id;
    setBranchSelections(previous => previous.get(group) === id ? previous : new Map(previous).set(group, id));
    storeBranchSelection(group, id);
  }

  return { chatId, selectedChat, branchSelections, select, forgetMissing, rememberBranch };
}
