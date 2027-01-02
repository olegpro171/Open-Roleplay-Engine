import type { StorySnapshot } from '../../shared/transcript';
import type { WorkspaceLibrary } from '../../shared/library';
import type { StoryPreview } from './useStoryPreview';
import { DisclosureSummary } from '../ui/DisclosureSummary';
import { t, useLocale, locale } from '../localization/localization';
import { BudgetBreakdown, InputMeter } from '../workspace/context/PromptPeek';
import { ChatCharacterPortrait } from '../ui/files/Pictures';
import { StorySidebarIdentity } from '../features/story/StorySidebarIdentity';

type Props = {
  snapshot: StorySnapshot;
  library: WorkspaceLibrary;
  inspection: StoryPreview;
  rememberForChat: boolean;
  displayPortrait: boolean;
  contextExpanded: boolean;
  setContextExpanded: (expanded: boolean) => void;
  openPeek: () => void;
};

export function StorySidebar({
  snapshot, library, inspection, rememberForChat, displayPortrait, contextExpanded, setContextExpanded, openPeek,
}: Props) {
  useLocale();
  const {
    currentRequest, inspectionCurrent, countingInput, inspectionError, sidebarBudget,
    sidebarLimit, nextRequestEstimate, summariesEnabled,
  } = inspection;
  const selectedCharacterPicture = library.characterPictures.find(picture => picture.characterId === snapshot.settings.characterId);
  const contextCoverage = !summariesEnabled ? t('app.summaries_are_disabled')
    : snapshot.memory.selectedCount ? t('counts.summaries', { count: snapshot.memory.selectedCount }) : t('app.full_history');
  const coverageBesideTitle = sidebarBudget?.memoryMode === 'maximum' || sidebarBudget?.memoryMode === 'cache'
    || (summariesEnabled && Boolean(snapshot.memory.selectedCount));
  const activeTurns = currentRequest?.history?.verbatimTurns ?? (snapshot.totalTurns - snapshot.memory.archivedCount);
  return <>
    <p className="eyebrow">{t('app.current_chat')}</p>
    {displayPortrait && <ChatCharacterPortrait key={`${snapshot.id}:${selectedCharacterPicture?.key ?? ''}`} picture={selectedCharacterPicture} />}
    <StorySidebarIdentity title={snapshot.settings.title}
      connection={snapshot.connection ? `${snapshot.connection.name} — ${snapshot.connection.model}` : t('app.set_up_a_connection_to_begin')}
      hasPicture={displayPortrait && Boolean(selectedCharacterPicture)} contextHasSubtitle={!coverageBesideTitle}
      rememberForChat={rememberForChat ? snapshot.id : undefined} />
    <dl className="sidebar-stats">
      <div className="sidebar-stat-row">
        <dt>{t('memory_timeline.turns')}</dt>
        <dd title={t('app.saved_turns_kept_verbatim_in_the_current')}>{t('chat_workspace.turn_summary', {
          count: activeTurns, active: activeTurns.toLocaleString(locale()), total: snapshot.totalTurns.toLocaleString(locale()),
        })}</dd>
      </div>
      <div className="sidebar-request">
        <dt>{inspection.estimateTitle}</dt>
        <dd className={nextRequestEstimate && sidebarLimit && nextRequestEstimate.budget.inputTokens > sidebarLimit.limit ? 'over-limit' : undefined}>
          {nextRequestEstimate ? <><strong>≈ {nextRequestEstimate.budget.inputTokens.toLocaleString(locale())}</strong>{' '}
            {t('prompt_peek.token_unit', { count: nextRequestEstimate.budget.inputTokens })}</> : <strong>—</strong>}
          {nextRequestEstimate && sidebarLimit && <InputMeter input={nextRequestEstimate.budget.inputTokens} memoryMode={nextRequestEstimate.budget.memoryMode} {...sidebarLimit} />}
        </dd>
      </div>
      <div className="sidebar-stat-row sidebar-limit">
        <dt>{t(sidebarLimit?.kind !== 'target' ? 'chat_workspace.input_capacity' : sidebarBudget?.memoryMode === 'cache' ? 'memory.input_limit' : 'chat_workspace.input_target')}</dt>
        <dd>{sidebarLimit?.limit.toLocaleString(locale()) ?? '—'}</dd>
      </div>
    </dl>
    <details className="context-dropdown" open={contextExpanded} onToggle={event => setContextExpanded(event.currentTarget.open)}>
      <DisclosureSummary>
        <span className="context-title">{t('app.context')}
          {coverageBesideTitle && <small>{contextCoverage}</small>}
        </span>
        {!coverageBesideTitle && <small className="context-subtitle">{contextCoverage}</small>}
      </DisclosureSummary>
      <div className="context-dropdown-body">
        {currentRequest && sidebarLimit ? <>
          <h3>{t('chat_workspace.input_breakdown')}</h3>
          <BudgetBreakdown request={currentRequest} compact />
          <button type="button" className="secondary" disabled={!inspectionCurrent} onClick={openPeek}>{t('app.prompt_peek')}</button>
        </> : <p className={countingInput ? 'small muted context-dropdown-loading' : 'small muted'}>{inspectionError || t('app.select_a_connection_to_inspect_input')}</p>}
      </div>
    </details>
  </>;
}
