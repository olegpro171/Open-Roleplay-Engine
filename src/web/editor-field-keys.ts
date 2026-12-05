import type { KeyboardEvent } from 'react';

const singleLineTypes = new Set(['text', 'search', 'url', 'tel', 'email', 'password', 'number']);

export function finishEditorFieldOnEnter(event: KeyboardEvent<HTMLFormElement>) {
  if (event.key !== 'Enter' || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
  const field = event.target;
  // Only this editor's fields: a portaled dialog can bubble through the editor.
  if (!(field instanceof HTMLInputElement) || field.form !== event.currentTarget || !singleLineTypes.has(field.type)) return;
  event.preventDefault();
  field.blur();
}
