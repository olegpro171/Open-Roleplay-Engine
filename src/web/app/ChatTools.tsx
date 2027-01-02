import type { StorySnapshot } from '../../shared/transcript';
import type { WorkspaceLibrary } from '../../shared/library';
import type { WorkspaceCommands } from '../workspace/sync/useWorkspaceCommands';
import type { Navigation } from './useWorkspaceNavigation';
import { useState, type ReactNode } from 'react';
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
import type { ComparedInput } from '../features/memory/MemoryOverview';
import { ChatWorkspace } from '../workspace/ChatWorkspace';

type Props = {
  snapshot: StorySnapshot;
  library: WorkspaceLibrary;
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
  // Carry only this visit's measured input into Memory. A newer draft, a
  // different branch or a changed revision invalidates the comparison.
  const [comparison, setComparison] = useState<(ComparedInput & {
    branch: string; revision: number; memoryRevision: number; draft: string;
  }) | null>(null);
  const sameInput = comparison && tab === 'memory' && comparison.branch === snapshot.id
    && comparison.revision === snapshot.revision && comparison.memoryRevision === snapshot.memory.revision
    && comparison.draft === inspection.nextInput;
  if (comparison && !sameInput) setComparison(null);
  function inspectBudget() {
    if (inspection.extraInput && live) setComparison({
      branch: snapshot.id, revision: snapshot.revision, memoryRevision: snapshot.memory.revision,
      draft: inspection.nextInput, kind: inspection.extraInput, inputTokens: live.budget.inputTokens,
    });
    setTab('memory');
  }

  if (tab === 'settings') return <ChatSetup key={snapshot.id} snapshot={snapshot} library={library}
    busy={busy} working={working} run={command} sidebar={sidebar} returnToChat={returnToChat} leaveGuard={chatSettingsLeave}
    addConnection={() => openLibrary({ kind: 'connections', action: 'create', returnTo: 'settings' })}
    openLibraryItem={openLibrary} />;

  if (tab === 'memory') {
    if (displayed?.snapshot.id !== snapshot.id || (summaryTarget && !current)) return null;
    return <Memory key={snapshot.id} comparedInput={sameInput && current ? comparison : null} sidebar={sidebar} returnToChat={() => leaveMemory(returnToChat)} initialSearch={summaryTarget} reopenSearch={() => leaveMemory(() => { returnToChat(); locations.openSearch(); })}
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
      view={inspectorView} setView={setInspectorView} estimateTitle={inspection.estimateTitle} live={snapshot.connection ? live : null}
      liveError={liveError} hasConnection={Boolean(snapshot.connection)} retryLive={retryLive} openSettings={() => setTab('settings')}
      liveWarnings={memoryStale ? [msg('app.memory_is_out_of_date_this_inspection')] : []}
      budgetNotice={inspectionBudgetWarning && <InlineNotice role="status" message={inspectionBudgetWarning}>
        {pinsIncluded && <button type="button" className="secondary" onClick={openPins}>{t('pins.title')}</button>}
        {summariesEnabled && <button type="button" className="secondary" onClick={inspectBudget}>{t('app.inspect_memory')}</button>}
      </InlineNotice>} />
  </ChatWorkspace>;
}
