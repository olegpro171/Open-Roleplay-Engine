import { t, useLocale, locale } from '../../localization/localization';
import { Icon, type IconName } from '../Icon';
import { capturePopupScroll, popupInput, restorePopupFocusAfterEscape, type PopupInput } from '../../platform/input/popup-input';
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type InputHTMLAttributes, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

type Option = { value: string; label: string; disabled?: boolean; description?: ReactNode; leading?: ReactNode; trailing?: ReactNode };
type DropdownProps = {
  value: string; onChange: (value: string) => void; options: Option[];
  'aria-label'?: string; 'aria-describedby'?: string; disabled?: boolean; editable?: boolean; required?: boolean; minMenuWidth?: number;
  presentation?: 'heading'; triggerRef?: RefObject<HTMLButtonElement | null>; fitOptionLabels?: boolean; compactIcon?: IconName;
};

export function Dropdown({ value, onChange, options, disabled, editable, required, minMenuWidth, presentation, triggerRef, fitOptionLabels, compactIcon, 'aria-label': label, 'aria-describedby': describedBy }: DropdownProps) {
  useLocale();
  const heading = presentation === 'heading';
  const fitMenu = fitOptionLabels && !heading;
  const Anchor = heading ? 'span' : 'div';
  const id = useId(), anchor = useRef<HTMLElement>(null), popup = useRef<HTMLDivElement>(null);
  const openedWith = useRef<PopupInput>('keyboard');
  const [open, setOpen] = useState(false), [active, setActive] = useState(0);
  const [position, setPosition] = useState<CSSProperties>({ left: 0, top: 0, width: 0, maxHeight: 280 });
  if (heading && open && disabled) setOpen(false);
  const visible = editable ? options.filter(option => option.label.toLowerCase().includes(value.toLowerCase())).slice(0, 100) : options;
  const expanded = open && visible.length > 0 && !disabled;
  const activeIndex = Math.min(active, Math.max(0, visible.length - 1));
  const selected = options.find(option => option.value === value);
  const selectedLabel = selected?.label ?? t("character_editor.none_selected");
  // A modal makes outside content inert, so its options must share the dialog.
  const portalTarget = anchor.current?.closest('dialog[open]') ?? document.body;
  function show() {
    openedWith.current = popupInput();
    const index = visible.findIndex(option => option.value === value);
    setActive(Math.max(0, index)); setOpen(true);
  }
  useLayoutEffect(() => {
    if (!expanded) return;
    const viewport = heading ? window.visualViewport : undefined;
    const place = () => {
      const rect = anchor.current?.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        setOpen(false);
        return;
      }
      if (heading) {
        const topEdge = viewport?.offsetTop ?? 0;
        const leftEdge = viewport?.offsetLeft ?? 0;
        const rightEdge = leftEdge + (viewport?.width ?? innerWidth);
        const below = topEdge + (viewport?.height ?? innerHeight) - rect.bottom - 12;
        const above = rect.top - topEdge - 12;
        const width = Math.min(Math.max(rect.width, minMenuWidth ?? 0), rightEdge - leftEdge - 16);
        const left = Math.max(leftEdge + 8, Math.min(rect.left, rightEdge - width - 8));
        const upwards = below < visible.length * 44 + 12 && above > below;
        setPosition({ left, width, maxHeight: Math.max(0, upwards ? above : below),
          ...(upwards ? { bottom: innerHeight - rect.top + 5 } : { top: rect.bottom + 5 }) });
        return;
      }
      const width = Math.max(rect.width, Math.min(minMenuWidth ?? 0, innerWidth - 24));
      const left = width > rect.width ? Math.min(rect.left, innerWidth - width - 12) : rect.left;
      const right = Math.max(12, innerWidth - rect.right);
      const availableWidth = Math.max(0, innerWidth - right - 12);
      const horizontal = fitMenu
        ? { right, minWidth: Math.min(width, availableWidth), maxWidth: availableWidth }
        : { left, width };
      const below = innerHeight - rect.bottom - 12, above = rect.top - 12;
      const upwards = below < Math.min(240, visible.length * 42 + 12) && above > below;
      const maxHeight = Math.min(280, upwards ? above : below);
      setPosition({ ...horizontal,
        top: upwards ? rect.top - Math.min(maxHeight, visible.length * 42 + 12) - 5 : rect.bottom + 5, maxHeight });
    };
    place();
    const sizeObserver = fitMenu ? new ResizeObserver(place) : undefined;
    if (anchor.current) sizeObserver?.observe(anchor.current);
    const scrollChanged = capturePopupScroll(anchor.current);
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !anchor.current?.contains(event.target) && !popup.current?.contains(event.target)) setOpen(false);
    };
    const dismissOnScroll = (event: Event) => {
      // Keep long option lists scrollable, including keyboard-driven scrolling.
      if (event.target instanceof Node && popup.current?.contains(event.target)) return;
      if (event.type === 'scroll' && !scrollChanged(event.target)) return;
      setOpen(false);
    };
    // A small finger movement can still end in a click. Wait until the browser
    // takes over a touch gesture or the workspace actually scrolls.
    const touchScrollEvent = heading ? 'pointercancel' : 'touchmove';
    if (!heading) document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('focusin', dismissOutside);
    window.addEventListener('resize', place);
    viewport?.addEventListener('resize', place);
    viewport?.addEventListener('scroll', place);
    window.addEventListener('scroll', dismissOnScroll, true);
    window.addEventListener('wheel', dismissOnScroll, { capture: true, passive: true });
    window.addEventListener(touchScrollEvent, dismissOnScroll, { capture: true, passive: true });
    return () => {
      sizeObserver?.disconnect();
      if (!heading) document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('focusin', dismissOutside);
      window.removeEventListener('resize', place);
      viewport?.removeEventListener('resize', place);
      viewport?.removeEventListener('scroll', place);
      window.removeEventListener('scroll', dismissOnScroll, true);
      window.removeEventListener('wheel', dismissOnScroll, true);
      window.removeEventListener(touchScrollEvent, dismissOnScroll, true);
    };
  }, [expanded, visible.length, minMenuWidth, heading, fitMenu]);
  useEffect(() => {
    const menu = popup.current;
    const option = menu?.querySelector<HTMLElement>('[data-active=true]');
    if (!expanded || !menu || !option) return;
    // Keep scrolling local to the list and recheck after portal placement:
    // options can wrap differently at the initial, unpositioned width.
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < menu.scrollTop) menu.scrollTop = top;
    else if (bottom > menu.scrollTop + menu.clientHeight) menu.scrollTop = bottom - menu.clientHeight;
  }, [activeIndex, expanded, position]);
  function choose(option: Option) { if (!option.disabled && !anchor.current?.querySelector(':disabled')) onChange(option.value); setOpen(false); }
  const props = {
    role: 'combobox' as const, 'aria-label': label, 'aria-describedby': describedBy, 'aria-expanded': expanded, 'aria-controls': expanded ? id : undefined,
    'aria-haspopup': 'listbox' as const, 'aria-activedescendant': expanded ? `${id}-${activeIndex}` : undefined, disabled,
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === 'Escape') {
        if (expanded) {
          event.preventDefault();
          event.stopPropagation();
          // Escape dismisses editable suggestions without leaving the input.
          if (!editable) restorePopupFocusAfterEscape(event.currentTarget, openedWith.current);
        }
        setOpen(false);
      }
      else if (event.key === 'Tab') setOpen(false);
      else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (!expanded) show();
        else {
          const step = event.key === 'ArrowDown' ? 1 : -1;
          let next = activeIndex;
          for (let i = 0; i < visible.length; i++) { next = (next + step + visible.length) % visible.length; if (!visible[next].disabled) break; }
          setActive(next);
        }
      } else if (expanded && (event.key === 'Enter' || (!editable && event.key === ' '))) { event.preventDefault(); choose(visible[activeIndex]); }
      else if (expanded && !editable && (event.key === 'Home' || event.key === 'End')) { event.preventDefault(); setActive(event.key === 'Home' ? 0 : visible.length - 1); }
      else if (!editable && event.key.length === 1 && !event.metaKey && (!event.ctrlKey || event.getModifierState('AltGraph'))) {
        const index = visible.findIndex(option => !option.disabled && option.label.toLowerCase().startsWith(event.key.toLowerCase()));
        if (index >= 0) {
          if (!expanded) openedWith.current = 'keyboard';
          setOpen(true);
          setActive(index);
        }
      }
    },
  };
  const triggerLabel = <OptionLabel label={selectedLabel} leading={heading ? undefined : selected?.leading} trailing={selected?.trailing} inTrigger />;
  return <Anchor className={heading ? 'dropdown heading-dropdown' : 'dropdown'} ref={element => { anchor.current = element; }}>
    {editable ? <input {...props} required={required} autoComplete="off" value={value} onFocus={show} onClick={show} onChange={event => { onChange(event.target.value); setActive(0); setOpen(true); }} />
      : <button {...props} aria-description={compactIcon ? selectedLabel : selected?.trailing && typeof selected.description === 'string' ? selected.description : undefined}
        title={compactIcon ? selectedLabel : undefined} ref={triggerRef} type="button" className="select-trigger" onClick={event => {
        if (expanded) setOpen(false);
        else {
          // WebKit can leave a pointer-activated button unfocused. The
          // combobox needs focus to handle arrows and Escape while open.
          event.currentTarget.focus({ preventScroll: true });
          show();
        }
      }}>
        {fitOptionLabels ? <span className="select-trigger-labels">
          {options.map(option => <span key={option.value} aria-hidden="true">{option.label}</span>)}
          {triggerLabel}
        </span> : triggerLabel}
        <Icon name="ArrowShortBottom" />
        {compactIcon && <span className="select-trigger-compact-icon"><Icon name={compactIcon} /></span>}
      </button>}
    {expanded && heading && createPortal(<div className="heading-select-backdrop" aria-hidden="true"
      onMouseDown={event => event.preventDefault()} onClick={() => {
        setOpen(false);
        anchor.current?.querySelector('button')?.focus({ preventScroll: true });
      }} />, portalTarget)}
    {expanded && createPortal(<div ref={popup} id={id} role="listbox" aria-label={label}
      className={`select-menu${heading ? ' heading-select-menu' : ''}${fitMenu ? ' select-menu-fit' : ''}`}
      style={fitMenu ? { ...position, width: 'max-content' } : position}
      onMouseDown={event => event.preventDefault()}>
      {visible.map((option, index) => <div role="option" id={`${id}-${index}`} key={option.value} aria-selected={option.value === value}
        aria-label={option.description ? option.label : undefined} aria-describedby={option.description ? `${id}-detail-${index}` : undefined}
        aria-disabled={option.disabled || undefined} data-active={index === activeIndex}
        onPointerMove={event => {
          // Changing the active option can scroll the list, so leave touch scrolling to the browser.
          if (event.pointerType !== 'touch') setActive(index);
        }} onClick={() => choose(option)}>
        {option.description ? <span className="select-option-detail"><OptionLabel {...option} />
          <small id={`${id}-detail-${index}`}>{option.description}</small></span> : <OptionLabel {...option} />}{(fitMenu || option.value === value) && <Icon name="Check" />}
      </div>)}
    </div>, portalTarget)}
  </Anchor>;
}

export function FadingLabel({ label, className, id }: { label: string; className: string; id?: string }) {
  const clipped = useRef<HTMLSpanElement>(null);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const element = clipped.current;
    if (!element) return;
    const measure = () => setOverflows(element.scrollWidth > element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [label]);
  return <span id={id} className={`${className} fading-label`} ref={clipped} data-overflows={overflows || undefined}
    title={overflows ? label : undefined}>{label}</span>;
}

function OptionLabel({ label, leading, trailing, inTrigger }: Pick<Option, 'label' | 'leading' | 'trailing'> & { inTrigger?: boolean }) {
  const text = inTrigger ? <FadingLabel className="select-label select-option-text" label={label} />
    : <span className="select-option-text">{label}</span>;
  const markedText = trailing ? <span className="label-with-indicator">{text}{trailing}</span> : text;
  if (!leading) return markedText;
  return <span className="select-option-content">
    <span className="select-option-leading" aria-hidden="true">{leading}</span>
    {markedText}
  </span>;
}

export const NumberDraftContext = createContext<{
  values: Readonly<Record<string, string>>;
  set: (field: string, value: string | undefined) => void;
} | null>(null);

export function useNumberDraft(initial?: Record<string, string>) {
  const [values, setValues] = useState<Record<string, string>>(() => initial ?? {});
  const set = useCallback((field: string, value: string | undefined) => {
    setValues(previous => {
      if (previous[field] === value) return previous;
      if (value !== undefined) return { ...previous, [field]: value };
      const { [field]: _removed, ...remaining } = previous;
      return remaining;
    });
  }, []);
  return { values, set, dirty: Object.keys(values).length > 0 };
}

export function NumberInput({ value, onChange, onEdit, min = 1, max = 10_000_000, draftField, autosaveLabel, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'min' | 'max' | 'type'> & { value: number; onChange: (value: number) => void; onEdit?: () => void; min?: number; max?: number; draftField?: string; autosaveLabel?: string }) {
  useLocale();
  const numberLocale = locale();
  const [text, setText] = useState(String(value));
  const draft = useContext(NumberDraftContext);
  const visibleText = draftField ? draft?.values[draftField] ?? text : text;
  const input = useRef<HTMLInputElement>(null);
  const published = useRef(value);
  useEffect(() => { if (value !== published.current) { setText(String(value)); published.current = value; } }, [value]);
  const errorId = useId();
  const [blurredInvalid, setBlurredInvalid] = useState(false);
  const invalid = visibleText === ''
    ? !!autosaveLabel && props.required
    : !/^\d+$/.test(visibleText) || Number(visibleText) < min || Number(visibleText) > max;
  const message = invalid ? t('controls.enter_a_whole_number_from_to', { value: min.toLocaleString(numberLocale), value2: max.toLocaleString(numberLocale) }) : '';
  useEffect(() => { input.current?.setCustomValidity(message); }, [message]);
  const showError = !!autosaveLabel && blurredInvalid && !!message && !props.disabled;
  const field = <input {...props} ref={input} type="text" inputMode="numeric" pattern="[0-9]+" value={visibleText}
    aria-label={autosaveLabel ?? props['aria-label']} aria-invalid={showError || props['aria-invalid']}
    aria-describedby={[props['aria-describedby'], showError && errorId].filter(Boolean).join(' ') || undefined}
    onBlur={event => {
      if (autosaveLabel) setBlurredInvalid(!!message);
      props.onBlur?.(event);
    }} onChange={event => {
      const next = event.target.value;
      onEdit?.();
      const numeric = /^\d+$/.test(next);
      const parsed = Number(next);
      const valid = numeric && parsed >= min && parsed <= max;
      if (draftField && draft) {
        draft.set(draftField, valid ? undefined : next);
        if (!valid) return;
      }
      setText(next);
      if (autosaveLabel) {
        if (!valid) return;
        setBlurredInvalid(false);
      }
      if (numeric) { published.current = parsed; onChange(parsed); }
    }} />;
  if (!autosaveLabel) return field;
  return <label>{autosaveLabel}{field}
    {showError && <small id={errorId} role="alert" className="settings-number-error">{message}</small>}
  </label>;
}
