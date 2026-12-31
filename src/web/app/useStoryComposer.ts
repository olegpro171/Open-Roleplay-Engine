import type { SessionAccess } from '../workspace/sync/useSession';
import type { WorkspaceSync } from './useWorkspaceSync';
import type { Navigation } from './useWorkspaceNavigation';
import type { StoryEditor } from '../features/story/composer/useStoryEditor';
import type { StoryDialogState } from './StoryDialogs';
import type { WorkspaceSnapshots } from '../workspace/sync/useWorkspaceSnapshots';
import { useSuggestionDraft } from '../features/story/composer/useSuggestionDraft';
import { useComposerActions } from '../features/story/composer/useComposerActions';
import { useComposerShortcuts } from '../features/story/composer/useComposerShortcuts';
import { useStoryNotices } from '../features/story/composer/useStoryNotices';
import { useTurnPictures } from '../features/story/transcript/useTurnPictures';
import { generationState } from '../features/story/generation/generation-state';
import type { useBranchSelection } from '../workspace/useBranchSelection';
import type { useApplicationPreferences } from '../features/settings/useApplicationPreferences';
import type { BranchReads } from '../workspace/sync/retained-reads';
import type { useAuthorNote } from '../features/story/useAuthorNote';

type Options = {
  editor: StoryEditor;
  selection: ReturnType<typeof useBranchSelection>;
  branchReads: BranchReads;
  sync: WorkspaceSync;
  access: SessionAccess;
  navigation: Navigation;
  preferences: ReturnType<typeof useApplicationPreferences>;
  snapshots: WorkspaceSnapshots;
  authorNote: ReturnType<typeof useAuthorNote>;
  dialogs: StoryDialogState;
  scrollToLatest: () => void;
};

// This stays mounted across tools. Acknowledgements, recovered edits and
// collapsed notices can arrive while the composer itself is off screen.
export function useStoryComposer({
  editor, selection, branchReads, sync, access, navigation, preferences, snapshots, authorNote, dialogs, scrollToLatest,
}: Options) {
  const { chatId, selectedChat } = selection;
  const { library, snapshotRef } = snapshots;
  const { view, setPeek } = navigation;
  const { session, connectionWarning } = access;
  const { commands: { busy }, drafts, refresh } = sync;
  const { snapshot, composerForm } = editor;
  const pictures = useTurnPictures(chatId, sync.commands.command, busy || access.dataChanged || Boolean(editor.edit)
    || snapshot?.id !== chatId || generationState(snapshot).working);
  const { appearance, chatBehavior, chatBehaviorError } = preferences;
  const suggestions = useSuggestionDraft({ chatId, selectedChat, snapshot, composerForm, drafts, branchReads, commands: sync.commands, refresh });
  const actions = useComposerActions({ editor, suggestions, sync, authorNote, selection, access, view, setPeek, scrollToLatest });
  const storyShortcutActive = view === 'story' && session?.authenticated === true && Boolean(snapshot && library);
  const enterKeyBehavior = chatBehaviorError ? 'button-only' : chatBehavior?.settings.enterKeyBehavior ?? 'button-only';
  const shortcuts = useComposerShortcuts({ storyShortcutActive, actions, editor, enterKeyBehavior,
    busy, connectionWarning: Boolean(connectionWarning), notePending: authorNote.pending });
  const composerNotices = useStoryNotices({
    editor, actions, authorNote, authorNoteOpen: Boolean(dialogs.guidance), openGuidance: dialogs.openGuidance, textScale: appearance.settings.chatTextScale,
    selectedChat, snapshotRef, chatId, view, access, sync,
  });

  return { suggestions, actions, shortcuts, composerNotices, pictures };
}

export type StoryComposerState = ReturnType<typeof useStoryComposer>;
