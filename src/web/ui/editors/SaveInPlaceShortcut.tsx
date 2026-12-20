import { actionModifierHeld } from '../../platform/input/action-shortcuts';
import { useEffect, useRef } from 'react';
import { workspaceShortcut } from '../../platform/input/composer-shortcuts';

// Claim the editor action before a focused picker or the save-in-place handler.
export function useSaveAndExitShortcut() {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const save = (event: KeyboardEvent) => {
      if (!button.current || event.code !== 'KeyS' || event.defaultPrevented || event.shiftKey || !actionModifierHeld(event)
        || document.querySelector('dialog[open], [role="menu"], [role="listbox"], .tag-filter-panel')) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat && !button.current.disabled) button.current.click();
    };
    window.addEventListener('keydown', save, true);
    return () => window.removeEventListener('keydown', save, true);
  }, []);
  return button;
}

export function savesInPlace(event: { nativeEvent: Event }) {
  const submitter = (event.nativeEvent as SubmitEvent).submitter;
  return submitter?.hasAttribute('data-save-in-place') === true;
}

// The temporary submitter picks a mode without becoming the form's default
// Enter action. Native validation and the existing submit handler still run.
export function SaveInPlaceShortcut({ formId, enabled }: { formId: string; enabled: boolean }) {
  useEffect(() => {
    const save = (event: KeyboardEvent) => {
      if (!workspaceShortcut(event, 'KeyS')) return;
      const form = document.getElementById(formId);
      if (!(form instanceof HTMLFormElement)) return;
      event.preventDefault();
      if (!enabled || event.repeat || document.querySelector('dialog[open]')) return;
      const submitter = document.createElement('button');
      submitter.type = 'submit';
      submitter.hidden = true;
      submitter.dataset.saveInPlace = '';
      form.append(submitter);
      try { form.requestSubmit(submitter); }
      finally { submitter.remove(); }
    };
    window.addEventListener('keydown', save);
    return () => window.removeEventListener('keydown', save);
  }, [enabled, formId]);
  return null;
}
