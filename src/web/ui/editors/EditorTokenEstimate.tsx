import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { modelText } from '../../../core/model-text';
import { locale, t, useLocale } from '../../localization/localization';
import type { TokenEstimateRequest, TokenEstimateResponse } from './editor-token-estimate.worker';

type EstimateResult = (tokens: number | null) => void;
type PrepareText = (text: string) => string;
type Estimate = (text: string, omitBlank: boolean, receive: EstimateResult, prepareText?: PrepareText) => (() => void) | undefined;
const EstimateContext = createContext<Estimate | null>(null);

export function EditorTokenEstimates({ children }: { children: ReactNode }) {
  const worker = useRef<Worker | null>(null);
  const pending = useRef(new Map<number, EstimateResult>());
  const nextId = useRef(0);
  const estimate = useCallback<Estimate>((text, omitBlank, receive, prepareText) => {
    let content: string;
    try { content = modelText(prepareText ? prepareText(text) : text); }
    catch { receive(null); return; }
    if (content === '') { receive(0); return; }
    if (!worker.current) {
      try {
        const counter = new Worker(new URL('./editor-token-estimate.worker.ts', import.meta.url), { type: 'module' });
        counter.onmessage = ({ data }: MessageEvent<TokenEstimateResponse>) => {
          const receive = pending.current.get(data.id);
          pending.current.delete(data.id);
          receive?.(data.tokens);
        };
        counter.onerror = () => {
          counter.terminate();
          worker.current = null;
          for (const receive of pending.current.values()) receive(null);
          pending.current.clear();
        };
        worker.current = counter;
      } catch {
        receive(null);
        return;
      }
    }
    const id = ++nextId.current;
    pending.current.set(id, receive);
    worker.current.postMessage({ id, text: content, omitBlank } satisfies TokenEstimateRequest);
    return () => { pending.current.delete(id); };
  }, []);
  useEffect(() => {
    const waiting = pending.current;
    return () => {
      worker.current?.terminate();
      worker.current = null;
      waiting.clear();
    };
  }, []);
  return <EstimateContext.Provider value={estimate}>{children}</EstimateContext.Provider>;
}

export type TokenEstimateOptions = { omitBlank?: boolean; visibleOnly?: boolean; prepareText?: PrepareText };

export function useEditorTokenEstimate<T extends HTMLElement>(value: string | undefined, { omitBlank = false, visibleOnly = false, prepareText }: TokenEstimateOptions = {}) {
  const estimate = useContext(EstimateContext);
  const estimateNode = useRef<T>(null);
  const [visible, setVisible] = useState(false);
  const [result, setResult] = useState<{ value: string; omitBlank: boolean; prepareText?: PrepareText; tokens: number | null }>();
  const hasText = value !== undefined;
  const active = !visibleOnly || visible;
  const tokens = value === undefined ? undefined : value === '' || (omitBlank && !value.trim()) ? 0
    : result?.value === value && result.omitBlank === omitBlank && result.prepareText === prepareText ? result.tokens : undefined;
  useEffect(() => {
    const container = estimateNode.current?.parentElement;
    if (!hasText || !visibleOnly || !container) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(container);
    return () => observer.disconnect();
  }, [hasText, visibleOnly]);
  useEffect(() => {
    if (value === undefined || !active || !estimate || tokens !== undefined) return;
    let cancel: (() => void) | undefined;
    const timer = setTimeout(() => {
      cancel = estimate(value, omitBlank, tokens => setResult({ value, omitBlank, prepareText, tokens }), prepareText);
    }, 250);
    return () => { clearTimeout(timer); cancel?.(); };
  }, [active, estimate, omitBlank, prepareText, tokens, value]);
  return { tokens, estimateNode };
}

export function EditorTokenLabel({ id, label, value, options }: {
  id: string; label: string; value: string; options?: TokenEstimateOptions;
}) {
  const { tokens, estimateNode } = useEditorTokenEstimate<HTMLSpanElement>(value, options);
  return <span className="editor-token-label" ref={estimateNode}>
    <span>{label}</span>
    <EditorTokenCount id={id} tokens={tokens} />
  </span>;
}

export function LiveEditorTokenCount({ id, value, options }: { id: string; value: string; options?: TokenEstimateOptions }) {
  const { tokens, estimateNode } = useEditorTokenEstimate<HTMLElement>(value, options);
  return <EditorTokenCount id={id} tokens={tokens} ref={estimateNode} />;
}

export function EditorTokenCount({ id, tokens, ref }: { id: string; tokens: number | null | undefined; ref?: Ref<HTMLElement> }) {
  useLocale();
  return <small id={id} ref={ref} className="editor-token-estimate">
    {typeof tokens === 'number' ? t('libraries.participant_card_token_estimate', { tokens: tokens.toLocaleString(locale()) })
      : tokens === null ? t('libraries.field_token_estimate_unavailable') : <>
      <span aria-hidden="true">—</span>
      <span className="sr-only">{t('libraries.field_token_estimate_pending')}</span>
    </>}
  </small>;
}
