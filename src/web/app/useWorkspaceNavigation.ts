import type { LibraryView } from '../../shared/library';
import { lastLibrarySection, type LibraryCategory, type SetupParticipant, type LibraryDestination, type SetupReturn } from '../workspace/library/library-navigation';
import type { useBranchSelection } from '../workspace/useBranchSelection';
import type { WorkspaceTab, WorkspaceDestination, WorkspaceView } from '../workspace/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { InspectorView } from '../features/inspector/RequestInspector';
import { emptyNewChatSelections, type NewChatSelections } from '../features/chat-setup/NewChatPage';
import { useLibraryLeaveGuard } from '../features/library/LibraryDraft';
import { useEditorLeaveGuard } from '../ui/editors/EditorLeaveGuard';

export function useWorkspaceNavigation({ chatId, selectedChat }: ReturnType<typeof useBranchSelection>, storyId: string | undefined, authenticated: boolean, soleCharacter: boolean) {
  const libraryLeave = useLibraryLeaveGuard(authenticated);
  const [tab, setTab] = useState<WorkspaceTab>(() => libraryLeave.drafts.recovered() ? 'library' : 'story');
  // Setup can take over the workspace tab while a saved chat stays selected.
  const [newChatRequested, setNewChatRequested] = useState(() => {
    const editor = libraryLeave.drafts.recovered()?.editor;
    return editor !== undefined && 'returnTo' in editor && editor.returnTo === 'story';
  });
  const workspaceView: 'story' | 'new-chat' = chatId === null || newChatRequested ? 'new-chat' : 'story';
  const view: WorkspaceView = tab === 'story' ? workspaceView : tab;
  const [section, setSection] = useState<LibraryCategory>(() => libraryLeave.drafts.recovered()?.editor.kind ?? lastLibrarySection());
  const [homeSelections, setHomeSelections] = useState(emptyNewChatSelections);
  const [pickingParticipant, setPickingParticipant] = useState(false);
  const showPreview = view === 'new-chat' && (soleCharacter || homeSelections.characterId || homeSelections.personaId);
  const needsParticipants = view === 'settings' || showPreview || pickingParticipant;
  const libraryView: LibraryView = view === 'library' && section !== 'chats' ? section
    : needsParticipants ? 'participants' : 'index';
  const visibleView = useRef<WorkspaceView>(view);
  visibleView.current = view;
  const memoryLeave = useEditorLeaveGuard(tab === 'memory' ? chatId : null);
  const chatSettingsLeave = useEditorLeaveGuard(authenticated && tab === 'settings' ? storyId ?? null : null);
  const leaveEditor = tab === 'settings' ? chatSettingsLeave.leave : tab === 'memory' ? memoryLeave.leave : libraryLeave.leave;
  const [libraryTarget, setLibraryTarget] = useState<LibraryDestination | null>(null);
  const [peek, setPeek] = useState(false);
  const [inspectorRequestId, setInspectorRequestId] = useState('');
  const [inspectorView, setInspectorView] = useState<InspectorView | null>(null);
  useEffect(() => { if (tab !== 'request') setInspectorView(null); }, [tab]);
  useEffect(() => { setPeek(false); setInspectorRequestId(''); }, [storyId]);

  const returnToChat = useCallback(() => {
    setTab('story');
    setPeek(false);
    setInspectorRequestId('');
  }, []);
  function openNewChat() {
    setNewChatRequested(true);
    setTab('story');
  }
  const changeSection = useCallback((kind: LibraryCategory) => {
    // A direct editor target applies only when entering Libraries.
    setLibraryTarget(null);
    setSection(kind);
  }, []);
  function openLibrary(destination: LibraryDestination | null) {
    if (destination) setSection(destination.kind);
    setLibraryTarget(destination);
    setTab('library');
  }
  function chooseHomeSelection(key: keyof NewChatSelections, id: string | null) {
    setHomeSelections(current => ({ ...current, [key]: id }));
  }

  function showChat(destination: 'story' | 'settings') {
    setNewChatRequested(false);
    setPeek(false);
    setInspectorRequestId('');
    setTab(destination);
  }
  function withoutChat() {
    setPeek(false);
    setInspectorRequestId('');
    setTab(current => current === 'library' || current === 'data' ? current : 'story');
  }
  function signedOut() {
    libraryLeave.drafts.clear();
    setLibraryTarget(null);
    setNewChatRequested(false);
    setTab(current => current === 'library' || current === 'settings' ? 'story' : current);
  }

  function setupFinished(destination: SetupReturn, participant?: SetupParticipant) {
    if (participant) chooseHomeSelection(participant.kind === 'characters' ? 'characterId' : 'personaId', participant.id);
    setLibraryTarget(null);
    // Existing editor drafts use 'story' as the persisted return to new-chat setup.
    if (destination === 'story' || !selectedChat.current) openNewChat();
    else setTab(destination);
  }

  function inspect(id: string) {
    setInspectorRequestId(id);
    setInspectorView(null);
    setTab('request');
  }
  function selectRequest(id: string) {
    setInspectorRequestId(id);
    if (inspectorView === 'compare' && !id.startsWith('generation:') || inspectorView === 'response' && !id) setInspectorView(null);
  }
  function navigateWorkspace(destination: WorkspaceDestination, returnFocus?: HTMLButtonElement) {
    if (destination === 'library' && tab === 'library') return;
    leaveEditor(() => {
      if (destination === 'library') setLibraryTarget(null);
      if (destination === 'story' && (tab === 'settings' || tab === 'memory' || tab === 'request')) returnToChat();
      else setTab(destination);
    }, { returnFocus });
  }

  return {
    tab, view, visibleView, section, changeSection, libraryView, setPickingParticipant, workspaceView, setTab, navigateWorkspace, returnToChat, showChat, withoutChat, signedOut,
    libraryLeave, memoryLeave, chatSettingsLeave, libraryTarget, openLibrary, setupFinished, openNewChat,
    homeSelections, chooseHomeSelection, resetHomeSelections: () => setHomeSelections(emptyNewChatSelections),
    peek, setPeek, inspect, selectRequest, inspectorRequestId, inspectorView, setInspectorView,
  };
}

export type Navigation = ReturnType<typeof useWorkspaceNavigation>;
