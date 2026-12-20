import { useEffect, useEffectEvent, useRef } from 'react';
import { useShortcutHints } from '../platform/input/action-shortcuts';
import { ActionMenu } from '../ui/controls/ActionMenu';
import { PresetUpdateDot } from '../ui/PresetUpdateDot';
import { Icon } from '../ui/Icon';
import { t } from '../localization/localization';
import { isPhoneOrTablet, workspaceShortcut } from '../platform/input/composer-shortcuts';

const destinations = ['story', 'library', 'data'] as const;
export type WorkspaceDestination = (typeof destinations)[number];

export function WorkspaceNavigation({ current, labels, presetUpdates, busyLeavingEditor, navigate }: {
  current: WorkspaceDestination;
  labels: Record<WorkspaceDestination, string>;
  presetUpdates: boolean;
  busyLeavingEditor: boolean;
  navigate: (destination: WorkspaceDestination, returnFocus?: HTMLButtonElement) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const safariDock = navigator.vendor === 'Apple Computer, Inc.' && navigator.platform.startsWith('Mac')
    && !isPhoneOrTablet(navigator) && window.matchMedia('(display-mode: standalone)').matches;

  const showHints = useShortcutHints(safariDock);

  function disabled(key: WorkspaceDestination) {
    return busyLeavingEditor && !(key === 'library' && current === 'library');
  }

  const handleShortcut = useEffectEvent((event: KeyboardEvent) => {
    const destination = destinations.find((_, index) => workspaceShortcut(event, `Digit${index + 1}`));
    if (!destination) return;
    event.preventDefault();
    if (!event.repeat && !disabled(destination)) navigate(destination);
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => handleShortcut(event);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  function links(compact: boolean) {
    return destinations.map((key, index) => <button key={key} type="button" role={compact ? 'menuitem' : undefined}
      tabIndex={compact ? -1 : undefined} aria-current={key === current ? 'page' : undefined}
      aria-keyshortcuts={safariDock ? `Control+${index + 1}` : `Meta+${index + 1} Control+${index + 1}`}
      aria-description={key === 'library' && presetUpdates ? t('builtin_presets.available') : undefined}
      disabled={disabled(key)}
      onClick={event => navigate(key, (compact && trigger.current) || event.currentTarget)}>
      {labels[key]}{key === 'library' && presetUpdates && <PresetUpdateDot />}
      {!compact && showHints && !disabled(key) && <kbd className="workspace-shortcut-hint" aria-hidden="true">{index + 1}</kbd>}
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
