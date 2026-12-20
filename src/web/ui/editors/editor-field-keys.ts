import type { KeyboardEvent } from 'react';

const singleLineTypes = new Set(['text', 'search', 'url', 'tel', 'email', 'password', 'number']);

export function finishEditorFieldOnEnter(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'Enter' || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
  const field = event.target;
  if (!(field instanceof HTMLInputElement) || !singleLineTypes.has(field.type)) return;
  // Portaled dialogs bubble through React, and nested forms own their own Enter action.
  const owner = event.currentTarget;
  if (owner instanceof HTMLFormElement ? field.form !== owner : field.form || !owner.contains(field)) return;
  event.preventDefault();
  field.blur();
}
