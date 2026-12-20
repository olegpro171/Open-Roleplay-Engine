import { t, useLocale } from '../../../localization/localization';
import { NumberSelector } from '../../../ui/controls/NumberSelector';
import type { TranscriptTurn } from '../../../../shared/transcript';

export function ResponseVariants({ turn, locked, generatingVersion, regenerate, regenerateShortcut, select }: {
  turn: TranscriptTurn; locked: boolean;
  generatingVersion: boolean;
  regenerate?: () => void;
  regenerateShortcut?: 'regenerate';
  select: (id: string) => Promise<boolean>;
}) {
  useLocale();
  const variants = turn.complete ? turn.variants ?? [] : [];
  const activeIndex = variants.findIndex(variant => variant.id === turn.assistant.variantId);
  // Reserve a display slot; a response variant is saved only after success.
  const versionCount = variants.length + Number(generatingVersion);
  const activeNumber = generatingVersion ? versionCount : activeIndex + 1;
  return <VariantSelector kind="response" number={activeNumber} total={versionCount} locked={locked}
    selectionIdentity={turn.assistant.variantId + ':' + turn.assistant.revision}
    nextAction={regenerate && activeIndex === variants.length - 1 ? { label: t('turn_controls.regenerate_response'), run: regenerate, shortcut: regenerateShortcut } : undefined}
    choose={number => select(variants[number - 1].id)} />;
}

export function VariantSelector({ kind, number, total, locked, selectionIdentity, choose, nextAction }: {
  kind: 'response' | 'suggestion'; number: number; total: number; locked: boolean; selectionIdentity: string;
  choose: (number: number) => Promise<unknown> | void; nextAction?: { label: string; run: () => void; shortcut?: 'regenerate' };
}) {
  useLocale();
  const suggestion = kind === 'suggestion';
  return <NumberSelector number={number} total={total} locked={locked} selectionIdentity={selectionIdentity} choose={choose} nextAction={nextAction}
    labels={{
      group: t(suggestion ? 'impersonate.versions' : 'response_variants.response_versions'),
      previous: t(suggestion ? 'impersonate.previous' : 'response_variants.previous_response'),
      next: t(suggestion ? 'impersonate.next' : 'response_variants.next_response'),
      number: t(suggestion ? 'impersonate.version' : 'response_variants.response_version'),
      total: t(suggestion ? 'impersonate.total' : 'response_variants.response_versions_2', { versionCount: total }),
      jump: t(suggestion ? 'impersonate.jump' : 'response_variants.response_version_1_to_press_enter_to', { versionCount: total }),
    }} />;
}
