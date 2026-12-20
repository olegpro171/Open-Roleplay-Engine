import { useId, useLayoutEffect, useRef, useState, type InvalidEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../Icon';
import { t, useLocale } from '../../localization/localization';

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

export function RequiredFieldPrompts({ children }: { children: ReactNode }) {
  const [field, setField] = useState<Field | null>(null);
  const handlingMissing = useRef<boolean | null>(null);
  const id = useId();
  const prompt = useRef<HTMLDivElement>(null);
  useLocale();

  function invalid(event: InvalidEvent<HTMLDivElement>) {
    const control = event.target;
    if (!(control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement || control instanceof HTMLSelectElement)) return;
    // Native submission reports every invalid control synchronously, in form order.
    // Let the first one own focus, including when later controls have a different error.
    if (handlingMissing.current !== null) {
      if (handlingMissing.current) event.preventDefault();
      return;
    }
    if (event.defaultPrevented) return;
    const custom = control.validity.valueMissing && !control.validity.customError;
    handlingMissing.current = custom;
    window.setTimeout(() => { handlingMissing.current = null; }, 0);
    if (!custom) return;
    event.preventDefault();
    setField(control);
    // Editor-level invalid handlers have already revealed hidden tabs and disclosures.
    control.focus();
  }

  useLayoutEffect(() => {
    const node = prompt.current;
    if (!field || !node) return;
    const dismiss = () => setField(null);
    const previousInvalid = field.getAttribute('aria-invalid');
    const previousError = field.getAttribute('aria-errormessage');
    field.setAttribute('aria-invalid', 'true');
    field.setAttribute('aria-errormessage', id);
    const viewport = window.visualViewport;
    const place = () => {
      if (document.activeElement !== field || !field.validity.valueMissing || !field.getClientRects().length) {
        dismiss();
        return;
      }
      const rect = field.getBoundingClientRect();
      const left = viewport?.offsetLeft ?? 0, top = viewport?.offsetTop ?? 0;
      const right = left + (viewport?.width ?? innerWidth), bottom = top + (viewport?.height ?? innerHeight);
      if (rect.bottom <= top || rect.top >= bottom) { dismiss(); return; }
      node.style.maxWidth = `${Math.max(0, right - left - 16)}px`;
      node.style.left = `${Math.max(left + 8, Math.min(rect.right, right - 8) - node.offsetWidth)}px`;
      const above = rect.top - node.offsetHeight - 5;
      node.style.top = `${above >= top + 4 ? above : Math.min(rect.bottom + 5, bottom - node.offsetHeight - 4)}px`;
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    };
    place();
    const size = new ResizeObserver(place);
    size.observe(field);
    size.observe(node);
    const events = new AbortController();
    const options = { signal: events.signal };
    field.addEventListener('input', dismiss, options);
    field.addEventListener('change', dismiss, options);
    field.addEventListener('blur', dismiss, options);
    window.addEventListener('keydown', escape, { ...options, capture: true });
    window.addEventListener('scroll', place, { ...options, capture: true });
    window.addEventListener('resize', place, options);
    viewport?.addEventListener('resize', place, options);
    viewport?.addEventListener('scroll', place, options);
    return () => {
      events.abort();
      size.disconnect();
      if (field.getAttribute('aria-errormessage') === id) {
        if (previousError === null) field.removeAttribute('aria-errormessage');
        else field.setAttribute('aria-errormessage', previousError);
        if (previousInvalid === null) field.removeAttribute('aria-invalid');
        else field.setAttribute('aria-invalid', previousInvalid);
      }
    };
  }, [field, id]);

  return <div onInvalid={invalid}>{children}{field && createPortal(
    <div ref={prompt} className="required-field-prompt" id={id} role="alert">
      <Icon name="ErrorOutline" />{t('controls.fill_in_this_field')}
    </div>, field.closest('dialog[open]') ?? document.body,
  )}</div>;
}
