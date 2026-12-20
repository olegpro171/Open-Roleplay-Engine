import type { StorySnapshot } from '../../shared/transcript';
import type { LibrarySnapshot } from '../../shared/library';
import type { WorkspaceCommands } from '../workspace/sync/useWorkspaceCommands';
import type { Navigation } from './useWorkspaceNavigation';
import type { ReactNode } from 'react';
import type { StoryPreview } from './useStoryPreview';
import type { MemoryRead } from '../features/memory/useMemoryRead';
import type { useStoryNotices } from '../features/story/composer/useStoryNotices';
import { generationState } from '../features/story/generation/generation-state';
import type { useStoryLocations } from './useStoryLocations';
import type { useApplicationPreferences } from '../features/settings/useApplicationPreferences';
import { InlineNotice } from '../ui/InlineNotice';
import { t, message as msg, useLocale } from '../localization/localization';
import { RequestInspector } from '../features/inspector/RequestInspector';
import { ChatSetup } from '../features/chat-setup/ChatSetup';
import { Memory } from '../features/memory/Memory';
import { ChatWorkspace } from '../workspace/ChatWorkspace';

type Props = {
  snapshot: StorySnapshot;
  library: LibrarySnapshot;
  navigation: Navigation;
  sidebar: ReactNode;
  inspection: StoryPreview;
  memory: MemoryRead;
  locations: ReturnType<typeof useStoryLocations>;
  commands: WorkspaceCommands;
  preferences: ReturnType<typeof useApplicationPreferences>;
  composerNotices: ReturnType<typeof useStoryNotices>;
  toolRefresh: number;
};

export function ChatTools({
  snapshot, library, navigation, sidebar, inspection, memory, locations, commands, preferences, composerNotices, toolRefresh,
}: Props) {
  useLocale();
  const {
    tab, setTab, returnToChat, chatSettingsLeave, memoryLeave, openLibrary,
    inspectorRequestId, inspectorView, setInspectorView,
  } = navigation;
  const { working, preparing, latest } = generationState(snapshot);
  const { busy, command } = commands;
  const { behaviorEditor } = preferences;
  const { displayed, current } = memory;
  const { summaryTarget, openPins } = locations;
  const { live, liveError, retryLive, memoryStale, inspectionBudgetWarning, pinsIncluded, summariesEnabled } = inspection;
  const leaveMemory = memoryLeave.leave;

  if (tab === 'settings') return <ChatSetup key={snapshot.id} snapshot={snapshot} library={library}
    busy={busy} working={working} run={command} sidebar={sidebar} returnToChat={returnToChat} leaveGuard={chatSettingsLeave}
    addConnection={() => openLibrary({ kind: 'connections', action: 'create', returnTo: 'settings' })}
    openLibraryItem={openLibrary} />;

  if (tab === 'memory') {
    if (displayed?.snapshot.id !== snapshot.id || (summaryTarget && !current)) return null;
    return <Memory key={snapshot.id} sidebar={sidebar} returnToChat={() => leaveMemory(returnToChat)} initialSearch={summaryTarget} reopenSearch={() => leaveMemory(() => { returnToChat(); locations.openSearch(); })}
      snapshot={displayed.snapshot} library={library} behavior={behaviorEditor} outcomes={composerNotices.outcomes} hasConnection={Boolean(snapshot.connection)} leaveGuard={memoryLeave}
      refreshId={displayed.refreshId} busy={busy || !current} run={command} preparation={preparing}
      openSettings={() => leaveMemory(() => setTab('settings'))} openPins={() => leaveMemory(openPins)}
      inspectRequest={id => leaveMemory(() => navigation.inspect(id))} editPreset={id => leaveMemory(() => openLibrary({ kind: 'contexts', id }))}
      editPricing={id => leaveMemory(() => openLibrary({ kind: 'connections', id, action: 'pricing', returnTo: 'memory' }))} />;
  }

  if (tab !== 'request') return null;
  return <ChatWorkspace chatTitle={snapshot.settings.title} sidebar={sidebar} returnToChat={returnToChat}>
    <RequestInspector key={snapshot.id} chatId={snapshot.id} historyChange={`${toolRefresh}:${latest?.id}:${latest?.status}:${latest?.requestAvailable}`}
      selectedId={inspectorRequestId} select={navigation.selectRequest}
      view={inspectorView} setView={setInspectorView} live={snapshot.connection ? live : null}
      liveError={liveError} hasConnection={Boolean(snapshot.connection)} retryLive={retryLive} openSettings={() => setTab('settings')}
      liveWarnings={memoryStale ? [msg('app.memory_is_out_of_date_this_inspection')] : []}
      budgetNotice={inspectionBudgetWarning && <InlineNotice role="status" message={inspectionBudgetWarning}>
        {pinsIncluded && <button type="button" className="secondary" onClick={openPins}>{t('pins.title')}</button>}
        {summariesEnabled && <button type="button" className="secondary" onClick={() => setTab('memory')}>{t('app.inspect_memory')}</button>}
      </InlineNotice>} />
  </ChatWorkspace>;
}
