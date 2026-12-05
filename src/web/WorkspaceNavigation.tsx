import { useRef } from 'react';
import { ActionMenu } from './ActionMenu';
import { PresetUpdateDot } from './PresetUpdateDot';
import { Icon } from './Icon';
import { t } from './localization';

const destinations = ['story', 'library', 'data'] as const;
export type WorkspaceDestination = (typeof destinations)[number];

export function WorkspaceNavigation({ current, labels, presetUpdates, busyLeavingEditor, navigate }: {
  current: WorkspaceDestination;
  labels: Record<WorkspaceDestination, string>;
  presetUpdates: boolean;
  busyLeavingEditor: boolean;
  navigate: (destination: WorkspaceDestination, returnFocus: HTMLButtonElement) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  function links(compact: boolean) {
    return destinations.map(key => <button key={key} type="button" role={compact ? 'menuitem' : undefined}
      tabIndex={compact ? -1 : undefined} aria-current={key === current ? 'page' : undefined}
      aria-description={key === 'library' && presetUpdates ? t('builtin_presets.available') : undefined}
      disabled={busyLeavingEditor && !(key === 'library' && current === 'library')}
      onClick={event => navigate(key, (compact && trigger.current) || event.currentTarget)}>
      {labels[key]}{key === 'library' && presetUpdates && <PresetUpdateDot />}
      {compact && key === current && <Icon name="Check" />}
    </button>);
  }
  return <nav className="workspace-nav" aria-label={t('app.workspace')}>
    <div className="tabs">{links(false)}</div>
    <div className="compact-navigation">
      <ActionMenu label={t('app.workspace')} triggerDescription={presetUpdates ? t('builtin_presets.workspace_updates', { page: labels[current] }) : labels[current]} disabled={false} placement="workspace" triggerRef={trigger} triggerIcon="Menu">
        {links(true)}
      </ActionMenu>
      {presetUpdates && <PresetUpdateDot />}
    </div>
  </nav>;
}
