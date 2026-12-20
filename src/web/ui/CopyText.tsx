import { useCallback, useState } from 'react';
import { Icon } from './Icon';
import { t, useLocale } from '../localization/localization';
import type { WireMessage } from '../../shared/chatgpt';

export function promptText(messages: WireMessage[]) {
  return messages.map(({ role, content }) => `[${role}]\n${content}`).join('\n\n');
}

function copyWithSelection(text: string, button: HTMLButtonElement) {
  // The async clipboard API is unavailable on ordinary HTTP LAN origins.
  const container = button.closest('dialog[open]') ?? document.body;
  const selection = document.createElement('textarea');
  selection.className = 'sr-only';
  selection.readOnly = true;
  selection.value = text;
  container.append(selection);
  try {
    selection.focus({ preventScroll: true });
    selection.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    selection.remove();
    button.focus({ preventScroll: true });
  }
}

export function CopyText({ text, label, manualLabel }: { text: () => string; label: string; manualLabel: string }) {
  useLocale();
  const [copyResult, setCopyResult] = useState<'copied' | 'manual' | null>(null);
  const copied = copyResult === 'copied';
  const selectManualText = useCallback((field: HTMLTextAreaElement | null) => {
    if (!field) return;
    field.focus();
    field.select();
  }, []);
  async function copy(button: HTMLButtonElement) {
    const value = text();
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(value);
        setCopyResult('copied');
        return;
      }
    } catch {
      // The browser can deny async access even when it exposes the API.
    }
    if (button.isConnected) setCopyResult(copyWithSelection(value, button) ? 'copied' : 'manual');
  }
  return <div className="copy-text">
    <button type="button" className="quiet turn-action" aria-live="polite" onClick={event => void copy(event.currentTarget)}>
      <Icon name="CopyOutline" />
      <span className="prompt-copy-label">
        <span aria-hidden={copied}>{label}</span>
        <span aria-hidden={!copied}>{t('prompt_peek.copied')}</span>
      </span>
    </button>
    {copyResult === 'manual' && <label>
      {manualLabel}
      <textarea readOnly value={text()} ref={selectManualText} />
    </label>}
  </div>;
}
