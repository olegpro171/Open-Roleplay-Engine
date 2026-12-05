import { useEffect } from 'react';
import { workspaceShortcut } from './composer-shortcuts';

export function savesInPlace(event: { nativeEvent: Event }) {
  const submitter = (event.nativeEvent as SubmitEvent).submitter;
  return submitter?.hasAttribute('data-save-in-place') === true;
}

// The temporary submitter picks a mode without becoming the form's default
// Enter action. Native validation and the existing submit handler still run.
export function SaveInPlaceShortcut({ formId, enabled }: { formId: string; enabled: boolean }) {
  useEffect(() => {
    const save = (event: KeyboardEvent) => {
      if (!workspaceShortcut(event, 'KeyS') || document.querySelector('dialog[open], [role="menu"], [role="listbox"]')) return;
      const form = document.getElementById(formId);
      if (!(form instanceof HTMLFormElement)) return;
      event.preventDefault();
      if (!enabled || event.repeat) return;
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
