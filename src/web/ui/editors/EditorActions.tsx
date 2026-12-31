import { createContext, useContext, type MouseEventHandler } from 'react';
import { createPortal } from 'react-dom';
import { t, useLocale } from '../../localization/localization';
import { useSaveAndExitShortcut } from './SaveInPlaceShortcut';
import { actionShortcutProps } from '../../platform/input/action-shortcuts';
import { Icon } from '../Icon';

export const EditorActionsTarget = createContext<HTMLDivElement | null>(null);

export function EditorActions({ formId, disabled, close, cancelDisabled = false }: {
  formId: string;
  disabled: boolean;
  close: MouseEventHandler<HTMLButtonElement>;
  cancelDisabled?: boolean;
}) {
  useLocale();
  const saveButton = useSaveAndExitShortcut();
  const target = useContext(EditorActionsTarget);
  if (!target) return null;
  return createPortal(<div className="library-editor-actions editor-actions floating-controls" role="group" aria-label={t("editor_actions.editor_actions")}>
    <button ref={saveButton} type="submit" {...actionShortcutProps('S')} form={formId} disabled={disabled} title={t("editor_actions.save")} aria-label={t("editor_actions.save")}>
      <Icon name="SaveOutline" /><span>{t("editor_actions.save")}</span>
    </button>
    <button type="button" aria-keyshortcuts="Escape" data-shortcut-hint="Esc" className="secondary" disabled={cancelDisabled} onClick={close} title={t("character_import.cancel")} aria-label={t("character_import.cancel")}>
      <Icon name="Close" /><span>{t("character_import.cancel")}</span>
    </button>
  </div>, target);
}
