import { englishMessages } from '../../../shared/localization-en.js';
import { russianNavigationMessages } from '../../../shared/localization-ru.js';
import { destinations, workspaceLabelKeys, type WorkspaceDestination } from '../../workspace/navigation.js';

function SkeletonText({ lines = 1 }: { lines?: number }) {
  return Array.from({ length: lines }, (_, index) => <span className="story-skeleton-text" key={index}>
    <span className="story-skeleton-line" />
  </span>);
}

export function WorkspaceNavigationSkeleton({ labels }: { labels?: Record<WorkspaceDestination, string> }) {
  return <div className="workspace-nav story-skeleton-navigation" aria-hidden="true" inert>
    <div className="tabs">{destinations.map(destination => {
      const key = workspaceLabelKeys[destination];
      const newChat = !labels && destination === 'story';
      return <button type="button" key={destination}>
        <span className="story-skeleton-line" data-label={labels?.[destination] ?? englishMessages[key]}
          data-ru={!labels ? russianNavigationMessages[key] : undefined}
          data-new-chat={newChat ? englishMessages['libraries.new_chat'] : undefined}
          data-new-chat-ru={newChat ? russianNavigationMessages['libraries.new_chat'] : undefined} />
      </button>;
    })}</div>
    <div className="compact-navigation">
      <span className="action-menu-trigger"><span className="story-skeleton-line" /></span>
    </div>
  </div>;
}

export function InitialStoryShell() {
  return <div className="app" inert>
    <header className="topbar">
      <div className="brand story-skeleton-brand">
        <span className="brand-mark story-skeleton-line" />
        <span className="brand-name story-skeleton-line" data-label={englishMessages['app.ore']} />
      </div>
      <WorkspaceNavigationSkeleton />
      <div className="story-sidebar-control"><span className="story-skeleton-line" /></div>
      <div className="chat-details-slot"><span className="story-skeleton-line story-skeleton-chat-title" /></div>
    </header>
    <StorySkeleton sidebarVisible showCharacterPicture={false} ios={false} initialDocument />
  </div>;
}

export function StorySkeleton({ sidebarVisible, showCharacterPicture, showSpeakerNames = true, titleLines, connectionLines, contextHasSubtitle, ios, loadingLabel, initialDocument }: {
  sidebarVisible: boolean;
  showCharacterPicture: boolean;
  showSpeakerNames?: boolean;
  titleLines?: number;
  connectionLines?: number;
  contextHasSubtitle?: boolean;
  ios: boolean;
  loadingLabel?: string;
  initialDocument?: boolean;
}) {
  return <main className="story-layout story-skeleton" data-sidebar-hidden={!sidebarVisible || undefined}>
    {loadingLabel && <p role="status" className="sr-only">{loadingLabel}</p>}
    <aside className="story-meta story-navigation" inert>
      <div className="chat-details">
        <p className="eyebrow"><SkeletonText /></p>
        {(showCharacterPicture || initialDocument) && <div className="chat-character-portrait" hidden={initialDocument}>
          <div className="character-avatar" />
        </div>}
        <h1><SkeletonText lines={titleLines} /></h1>
        <p><SkeletonText lines={connectionLines} /></p>
        <dl className="sidebar-stats story-skeleton-stats">
          <div className="sidebar-stat-row"><dt><SkeletonText /></dt><dd><SkeletonText /></dd></div>
          <div className="sidebar-request">
            <dt><SkeletonText /></dt>
            <dd>
              <strong><span className="story-skeleton-line" /></strong>{' '}
              <span className="story-skeleton-line story-skeleton-unit" />
              <span className="input-meter story-skeleton-line" />
            </dd>
          </div>
          <div className="sidebar-stat-row sidebar-limit"><dt><SkeletonText /></dt><dd><SkeletonText /></dd></div>
        </dl>
        <div className="context-dropdown">
          <div className="disclosure-summary">
            <span className="story-skeleton-context-label"><SkeletonText /></span>
            {(contextHasSubtitle || initialDocument) && <small className="context-subtitle story-skeleton-context-label" hidden={initialDocument}>
              <SkeletonText />
            </small>}
            <span className="story-skeleton-line story-skeleton-icon" />
          </div>
        </div>
        <div className="chat-page-actions">
          {[0, 1, 2, 3, 4, 5, 6, 7].map(row => <div className="story-skeleton-action" key={row}>
            <span className="story-skeleton-line story-skeleton-icon" /><span className="story-skeleton-line story-skeleton-action-label" />
          </div>)}
        </div>
      </div>
    </aside>
    <div className="conversation" aria-hidden="true">
      <div className="transcript-frame">
        <div className="transcript">
          {[0, 1].map(turn => <div className="turn" key={turn}>
            <div className="turn-heading"><span className="story-skeleton-line" /></div>
            <div className="part user">
              {showSpeakerNames && <div className="part-heading"><span className="story-skeleton-line" /></div>}
              <div className="story-skeleton-prose">
                <span className="story-skeleton-line" /><span className="story-skeleton-line" />
              </div>
            </div>
            <div className="part assistant">
              {showSpeakerNames && <div className="part-heading"><span className="story-skeleton-line" /></div>}
              <div className="story-skeleton-prose">
                <span className="story-skeleton-line" /><span className="story-skeleton-line" /><span className="story-skeleton-line" />
              </div>
            </div>
          </div>)}
        </div>
      </div>
      <div className={ios ? 'composer composer-ios' : 'composer'}>
        <div className="composer-surface">
          <div className="action-menu-trigger" />
          <div className="composer-field">
            <span className="story-skeleton-line" /><span className="send-turn" />
          </div>
        </div>
      </div>
    </div>
  </main>;
}
