import { RangeSlider } from './RangeSlider';
import { openModal } from '../dialogs/dialog-focus';
import { ModalDialog } from '../dialogs/ModalDialog';
import { useEffect, useId, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { speechColorSchema } from '../../../shared/appearance';
import { type MessageKey } from '../../../shared/localization';
import { t, useLocale } from '../../localization/localization';
import { hexToHsl, hslToHex, type HslColor } from './hsl-color';
import { ChatTextPreview, type ChatPreviewAppearance } from '../text/ChatTextPreview';

const presetGroups: { label: MessageKey; colors: { name: MessageKey; hex: string }[] }[] = [
  { label: 'color_picker.vivid', colors: [
    { name: 'color_picker.coral', hex: '#f07878' }, { name: 'color_picker.orange', hex: '#efaa65' },
    { name: 'color_picker.gold', hex: '#e8cc65' }, { name: 'color_picker.green', hex: '#75c58e' },
    { name: 'color_picker.teal', hex: '#59c6ba' }, { name: 'color_picker.blue', hex: '#73a9ed' },
    { name: 'color_picker.violet', hex: '#aa8aeb' }, { name: 'color_picker.pink', hex: '#e98cbb' },
  ] },
  { label: 'color_picker.pastels', colors: [
    { name: 'color_picker.rose', hex: '#f2b8c6' }, { name: 'color_picker.peach', hex: '#f4c6a6' },
    { name: 'color_picker.butter', hex: '#f1e2a4' }, { name: 'color_picker.mint', hex: '#b8dfc4' },
    { name: 'color_picker.aqua', hex: '#afe2df' }, { name: 'color_picker.sky', hex: '#a8c9f0' },
    { name: 'color_picker.lavender', hex: '#cec0ee' }, { name: 'color_picker.lilac', hex: '#e4c0e4' },
  ] },
  { label: 'color_picker.muted_neutrals', colors: [
    { name: 'color_picker.dusty_rose', hex: '#bb929d' }, { name: 'color_picker.clay', hex: '#c3a58e' },
    { name: 'color_picker.sage', hex: '#a4b59b' }, { name: 'color_picker.slate', hex: '#95a9be' },
    { name: 'color_picker.cream', hex: '#eee5d5' }, { name: 'color_picker.silver', hex: '#b8bec8' },
    { name: 'color_picker.white', hex: '#ffffff' }, { name: 'color_picker.charcoal', hex: '#3c4350' },
  ] },
];

type PreviewProps = { speaker: 'character' | 'persona'; appearance: ChatPreviewAppearance };

export function ColorPicker({ label, value, valueLabel, onChange, speaker, appearance, disabled = false, instant = false, triggerRef, describedBy }: PreviewProps & {
  label: string; value: string; valueLabel?: string; onChange: (value: string) => void; disabled?: boolean; instant?: boolean;
  triggerRef?: Ref<HTMLButtonElement>; describedBy?: string;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const valueLabelId = useId();
  const description = [describedBy, valueLabel !== undefined ? valueLabelId : undefined].filter(Boolean).join(' ');
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  return <>
    <button ref={triggerRef} type="button" className="secondary color-picker-trigger" aria-label={label} aria-describedby={description || undefined}
      aria-haspopup="dialog" disabled={disabled} onClick={() => setOpen(true)}>
      <span className="color-picker-swatch" style={{ backgroundColor: value }} aria-hidden="true" />
      <span className="color-picker-value" id={valueLabel !== undefined ? valueLabelId : undefined}
        dir={valueLabel === undefined ? 'ltr' : undefined}>{valueLabel ?? value.toUpperCase()}</span>
    </button>
    {open && !disabled && <ColorPickerDialog label={label} value={value} speaker={speaker} appearance={appearance}
      instant={instant} change={onChange} cancel={() => setOpen(false)} apply={color => { onChange(color); setOpen(false); }} />}
  </>;
}

function ColorPickerDialog({ label, value, speaker, appearance, instant, change, cancel, apply }: PreviewProps & {
  label: string; value: string; instant: boolean; change: (color: string) => void; cancel: () => void; apply: (color: string) => void;
}) {
  useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId(), descriptionId = useId(), errorId = useId();
  const [hsl, setHsl] = useState(() => hexToHsl(value));
  const [color, setColor] = useState(value);
  const [hexDraft, setHexDraft] = useState(value);
  const valid = speechColorSchema.safeParse(hexDraft).success;

  useLayoutEffect(() => openModal(dialog.current), []);

  function chooseHex(hex: string) {
    setHexDraft(hex);
    const parsed = speechColorSchema.safeParse(hex);
    if (parsed.success) {
      setColor(parsed.data);
      setHsl(hexToHsl(parsed.data));
      if (instant) change(parsed.data);
    }
  }

  function changeHsl(channel: keyof HslColor, next: number) {
    // Keep HSL as the editing source, preserving hue through gray, black and white.
    const updated = { ...hsl, [channel]: next };
    const hex = hslToHex(updated);
    setHsl(updated);
    setColor(hex);
    setHexDraft(hex);
    if (instant) change(hex);
  }

  const channels: { channel: keyof HslColor; label: MessageKey; max: number; unit: string; background: string }[] = [
    { channel: 'hue', label: 'color_picker.hue', max: 360, unit: '°', background: 'linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)' },
    { channel: 'saturation', label: 'color_picker.saturation', max: 100, unit: '%', background: `linear-gradient(to right, hsl(${hsl.hue} 0% ${hsl.lightness}%), hsl(${hsl.hue} 100% ${hsl.lightness}%))` },
    { channel: 'lightness', label: 'color_picker.lightness', max: 100, unit: '%', background: `linear-gradient(to right, #000, hsl(${hsl.hue} ${hsl.saturation}% 50%), #fff)` },
  ];

  return createPortal(<ModalDialog ref={dialog} className="color-picker-dialog" aria-labelledby={titleId} aria-describedby={descriptionId}
    onDismiss={cancel}
    onKeyDown={event => {
      if (event.key !== 'Tab') return;
      const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('input:not(:disabled), button:not(:disabled)'));
      const first = controls[0], last = controls.at(-1);
      const onControl = controls.some(control => control === document.activeElement);
      if (event.shiftKey && (!onControl || document.activeElement === first)) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && (!onControl || document.activeElement === last)) {
        event.preventDefault();
        first?.focus();
      }
    }}>
    <header className="color-picker-heading"><h2 id={titleId}>{t('color_picker.title')}</h2><p id={descriptionId}>{label}</p></header>
    <div className="color-picker-body">
      <div className="color-picker-comparison">
        <div className="color-picker-swatches">
          {!instant && <div><span className="color-picker-swatch" style={{ backgroundColor: value }} aria-hidden="true" /><small>{t('color_picker.current')}</small></div>}
          <div><span className="color-picker-swatch" style={{ backgroundColor: color }} aria-hidden="true" /><small>{t(instant ? 'color_picker.current' : 'color_picker.new')}</small></div>
        </div>
        <ChatTextPreview chatTextScale={appearance.chatTextScale}
          characterSpeechColor={speaker === 'character' ? color : appearance.characterSpeechColor}
          personaSpeechColor={speaker === 'persona' ? color : appearance.personaSpeechColor} />
      </div>
      <div className="color-picker-controls">
        <div className="color-picker-channels" dir="ltr">{channels.map(({ channel, label: key, max, unit, background }) => <label key={channel}>
          <span>{t(key)}<output>{Math.round(hsl[channel])}{unit}</output></span>
          <RangeSlider colorTrack min={0} max={max} step={1} value={hsl[channel]} aria-label={t(key)} aria-valuetext={`${Math.round(hsl[channel])}${unit}`}
            style={{ backgroundImage: background }} onChange={event => changeHsl(channel, Number(event.target.value))} />
        </label>)}</div>
        <label className="color-picker-hex">{t('color_picker.hex')}
          <input type="text" dir="ltr" spellCheck={false} autoComplete="off" maxLength={7} value={hexDraft}
            aria-invalid={!valid} aria-describedby={!valid ? errorId : undefined} onChange={event => chooseHex(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); if (valid) { if (instant) cancel(); else apply(color); } } }} />
        </label>
        {!valid && <p id={errorId} className="color-picker-error" role="alert">{t('validation.use_a_six_digit_hex_color')}</p>}
        <div className="color-picker-presets">{presetGroups.map(group => <div role="group" aria-label={t(group.label)} key={group.label}>
          <h3>{t(group.label)}</h3>
          <div className="color-picker-palette">{group.colors.map(preset => <button type="button" key={preset.hex} className="color-picker-preset"
            aria-label={t(preset.name)} title={t(preset.name)} aria-pressed={color === preset.hex && valid} onClick={() => chooseHex(preset.hex)}>
            <span style={{ backgroundColor: preset.hex }} />
          </button>)}</div>
        </div>)}</div>
      </div>
    </div>
    <footer className="actions color-picker-footer">
      {instant ? <button type="button" className="secondary" onClick={cancel}>{t('reasoning.close')}</button> : <>
        <button type="button" className="secondary" onClick={cancel}>{t('character_import.cancel')}</button>
        <button type="button" disabled={!valid} onClick={() => apply(color)}>{t('color_picker.apply')}</button>
      </>}
    </footer>
  </ModalDialog>, document.body);
}
