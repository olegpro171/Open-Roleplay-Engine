import { ParticipantPickerContext } from '../workspace/library/ParticipantPicker';
import { FadingLabel } from '../ui/controls/FadingLabel';
import { storyHasPicture } from '../workspace/sync/workspace-load';
import type { Navigation } from './useWorkspaceNavigation';
import type { Appearance } from '../../shared/appearance';
import type { LauncherUpdate } from '../../shared/launcher-update';
import { type ReactNode, useState, type CSSProperties } from 'react';
import { BrandMark } from './BrandMark';
import { WorkspaceNavigation } from './WorkspaceNavigation';
import { workspaceLabelKeys } from '../workspace/navigation';
import { t, useLocale, useNavigationLabel } from '../localization/localization';
import { Icon } from '../ui/Icon';
import { LauncherUpdateNotice } from './LauncherUpdateNotice';
import type { WorkspaceLibrary } from '../../shared/library';
import { ChatDetailsTarget } from '../workspace/ChatWorkspace';
import { StorySkeleton, WorkspaceNavigationSkeleton } from '../features/story/StorySkeleton';
import { readStorySidebarLayout } from '../features/story/StorySidebarIdentity';
import type { useComposerKeyboard } from '../features/story/composer/useComposerKeyboard';

export function LoadingStory({ chatId, library, loadingStoryPicture, appearance, storySidebarVisible, ios }: {
  chatId: string | null; library: WorkspaceLibrary | null;
  loadingStoryPicture: { requestedChat: string; hasPicture: boolean } | null;
  appearance: Appearance; storySidebarVisible: boolean; ios: boolean;
}) {
  useLocale();
  const sidebarLayout = readStorySidebarLayout(chatId);
  const hasPicture = loadingStoryPicture?.requestedChat === chatId ? loadingStoryPicture.hasPicture
    : library ? storyHasPicture(library, chatId) : undefined;
  const showCharacterPicture = hasPicture === undefined ? sidebarLayout?.hasPicture ?? false
    : appearance.displayCharacterPicture && hasPicture;
  return <StorySkeleton sidebarVisible={storySidebarVisible} ios={ios}
    titleLines={sidebarLayout?.titleLines} connectionLines={sidebarLayout?.connectionLines} showCharacterPicture={showCharacterPicture}
    showSpeakerNames={appearance.showSpeakerNames}
    contextHasSubtitle={sidebarLayout?.contextHasSubtitle} loadingLabel={t('app.loading_your_story')} />;
}

export function AppShell({
  navigation, library, busy, storyLoading, storyReady, storySidebarVisible, setStorySidebarVisible,
  connectionDismissed, launcherUpdate, columnWidth, keyboardViewport, children,
}: {
  navigation: Navigation; library: WorkspaceLibrary | null; busy: boolean; storyLoading: boolean; storyReady: boolean;
  storySidebarVisible: boolean; setStorySidebarVisible: (visible: boolean) => void; connectionDismissed: boolean;
  launcherUpdate: LauncherUpdate | null; columnWidth: number; keyboardViewport: ReturnType<typeof useComposerKeyboard>;
  children: ReactNode;
}) {
  useLocale();
  const { tab, view, workspaceView, navigateWorkspace } = navigation;
  const [chatDetailsTarget, setChatDetailsTarget] = useState<HTMLDivElement | null>(null);
  const currentWorkspace = tab === 'library' || tab === 'data' ? tab : 'story';
  const label = useNavigationLabel();
  const workspaceLabels = {
    story: label(workspaceView === 'new-chat' ? 'libraries.new_chat' : workspaceLabelKeys.story),
    library: label(workspaceLabelKeys.library), data: label(workspaceLabelKeys.data),
  };
  const appStyle = {
    '--chat-column-width': `${columnWidth}px`,
    ...(keyboardViewport && {
      position: 'absolute', insetInline: 0, top: keyboardViewport.pageTop, height: keyboardViewport.height,
      '--composer-viewport-height': `${keyboardViewport.height}px`,
    }),
  } as CSSProperties;
  const sidebarToggleLabel = storySidebarVisible ? t('chat_workspace.hide_sidebar') : t('chat_workspace.show_sidebar');
  const header = <header className="topbar">
    <div className="brand"><BrandMark /><span className="brand-name">{t('app.ore')}</span></div>
    {library ? <WorkspaceNavigation current={currentWorkspace} labels={workspaceLabels} navigate={navigateWorkspace}
      presetUpdates={Object.values(library.builtinPresets ?? {}).some(preset => preset.updateAvailable)}
      busyLeavingEditor={busy && (tab === 'library' || tab === 'settings')} />
      : <WorkspaceNavigationSkeleton labels={workspaceLabels} />}
    {view === 'story' && library && storyReady ? <div className="story-sidebar-control">
      <button type="button" className="quiet" title={sidebarToggleLabel} aria-label={sidebarToggleLabel}
        aria-controls="story-sidebar" aria-expanded={storySidebarVisible} onClick={() => setStorySidebarVisible(!storySidebarVisible)}>
        <Icon name={storySidebarVisible ? 'SidebarHide' : 'SidebarShow'} />
      </button>
    </div> : storyLoading && <div className="story-sidebar-control" aria-hidden="true"><span className="story-skeleton-line" /></div>}
    <div className="chat-details-slot" ref={setChatDetailsTarget}>
      {storyLoading && <span className="story-skeleton-line story-skeleton-chat-title" aria-hidden="true" />}
    </div>
    <FadingLabel className="workspace-title" label={workspaceLabels[currentWorkspace]} />
    {connectionDismissed && <div className="server-outage" role="status">
      <Icon name="ErrorOutline" />{t('app.server_unreachable')}
    </div>}
    <LauncherUpdateNotice update={launcherUpdate} />
  </header>;
  return <ChatDetailsTarget.Provider value={chatDetailsTarget}>
    <div className="app" style={appStyle} data-story-sidebar-hidden={library && !storySidebarVisible || undefined}>
      {header}
      <ParticipantPickerContext.Provider value={navigation.setPickingParticipant}>{children}</ParticipantPickerContext.Provider>
    </div>
  </ChatDetailsTarget.Provider>;
}
