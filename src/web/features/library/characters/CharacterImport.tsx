import type { RunCommand } from '../../../workspace/sync/useWorkspaceCommands';
import { LoreDiagnostics } from '../../../workspace/context/LoreDiagnostics';
import { WarningDialog } from '../../../ui/dialogs/WarningDialog';
import { LibraryImport, LibraryImportError, StaleImportWarning, useLibraryImportSource } from '../../../ui/files/LibraryImport';
import { LocalizedError, formatMessage, type MessageText, errorText, t, message as msg, useLocale } from '../../../localization/localization';
import { newId } from '../../../platform/uuid';
import { CroppedPicture, PictureSquare } from '../../../ui/files/Pictures';
import { characterCardLimits } from '../../../../shared/character-card-limits';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { LibrarySnapshot } from '../../../../shared/library';
import type { CharacterImportResult, CharacterImportReview, TagPolicy } from '../../../../shared/tags';
import { ApiError, api } from '../../../platform/api';
import { TagImportActions, TagImportOptions } from './Tags';

type FileReview = CharacterImportReview & { digest: string };
type Pending = { file: File; review: FileReview; requestId: string; policy: TagPolicy; uncertain: boolean };
export function CharacterImport({ revision, busy, run, imported, leadingAction, hidden }: { leadingAction?: ReactNode; hidden?: boolean; revision: number; busy: boolean; run: RunCommand; imported: (result: CharacterImportResult, missing: boolean) => void }) {
  useLocale();
  const source = useLibraryImportSource();
  const [pending, setPending] = useState<Pending | null>(null), [working, setWorking] = useState(false), [error, setError] = useState<MessageText>('');
  const attempt = useRef(0), submitting = useRef(false), analysisAbort = useRef<AbortController | null>(null);
  const staleReason = useId();
  const stale = pending !== null && !working && !pending.uncertain && pending.review.revision !== revision;
  useEffect(() => () => { attempt.current++; analysisAbort.current?.abort(); }, []);
  async function analyze(file: File, requestId: string = newId()) {
    const current = ++attempt.current; setWorking(true); setError('');
    analysisAbort.current?.abort(); const controller = new AbortController(); analysisAbort.current = controller;
    try {
      const review = await api<FileReview>('/library/characters/preview', 'POST', file, controller.signal);
      if (current === attempt.current) setPending({ file, review, requestId, policy: 'all', uncertain: false });
    } catch (error) { if (current === attempt.current) setError(errorText(error, msg("character_import.could_not_analyze_this_card"))); }
    finally { if (current === attempt.current) setWorking(false); }
  }
  async function commit() {
    if (!pending || submitting.current) return;
    const captured = pending, current = attempt.current;
    submitting.current = true; setWorking(true); setError('');
    await run(async () => {
      let acknowledged = false;
      try {
        const query = new URLSearchParams({ revision: String(captured.review.revision), requestId: captured.requestId, tagPolicy: captured.policy, digest: captured.review.digest });
        const result = await api<CharacterImportResult>(`/library/import?${query}`, 'POST', captured.file);
        acknowledged = true;
        const snapshot = await api<LibrarySnapshot>('/library');
        if (current !== attempt.current) return;
        setPending(null); imported(result, result.ids.some(id => !snapshot.characters.some(character => character.id === id)));
      } catch (error) {
        if (current === attempt.current) {
          const definite = !acknowledged && error instanceof ApiError && error.status >= 400 && error.status < 500;
          setPending({ ...captured, uncertain: !definite });
          setError(errorText(error));
        }
      }
    });
    submitting.current = false;
    if (current === attempt.current) setWorking(false);
  }
  return <>
    <div className="actions library-toolbar" role="group" aria-label={t("character_import.library_actions")} hidden={hidden}>{leadingAction}
    <LibraryImport source={source} libraryShortcut label={t("character_import.import_character")} description={t('library_import.character_description')} accept=".json,.png" disabled={busy || working || Boolean(pending)} onChange={async event => {
      const file = event.target.files?.[0]; event.target.value = ''; if (!file) return;
      const current = ++attempt.current; setWorking(true); setError('');
      try {
        const { pngBytes, jsonBytes } = characterCardLimits;
        if (file.size > (file.name.toLowerCase().endsWith('.png') ? pngBytes : jsonBytes)) {
          throw new LocalizedError(msg('character_import.png_cards_are_limited_to_10_mb', { png: pngBytes / 1_000_000, json: jsonBytes / 1_000_000 }));
        }
        await analyze(file);
      } catch (error) { if (current === attempt.current) { setError(errorText(error, msg("character_import.could_not_read_the_card"))); setWorking(false); } }
    }} /></div>
    {!hidden && (pending || error) && <section className="character-import" aria-label={t("character_import.character_import")}>
    {pending && <div className="character-import-review"><h2>{t("character_import.review", { name: pending.review.name })}</h2>
      {pending.review.book && <p>{t("character_import.embedded_lorebook_entries_an_independent_linked_book", { name: pending.review.book.name, entries: pending.review.book.entries })}</p>}
      <div className="import-picture">
        <div className="picture-editor-square">{pending.review.picture?.status === 'ready' ? <CroppedPicture image={pending.review.picture.image} /> : <PictureSquare />}</div>
        <p className="import-description small muted" aria-label={t("character_import.character_description_preview")}>{pending.review.description}</p>
      </div>
      {pending.review.picture?.status === 'error' && <p role="alert">{t("character_import.cancel_and_select_a_card_with_valid", { message: formatMessage(pending.review.picture.localized ?? pending.review.picture.message) })}</p>}
      <LoreDiagnostics diagnostics={pending.review.diagnostics} />
      <TagImportOptions review={pending.review.tags} policy={pending.policy} change={policy => setPending({ ...pending, policy, requestId: newId() })} disabled={working || pending.uncertain} />
      {stale && <StaleImportWarning id={staleReason} message={t("character_import.the_library_changed_cancel_and_select_the")} />}
      {pending.uncertain && <p className="small">{t("character_import.a_command_has_been_sent_closing_this")}</p>}
      <TagImportActions effect={stale ? null : pending.review.tags.modes[pending.policy]}>
        <button type="button" aria-describedby={stale ? staleReason : undefined}
          disabled={busy || working || stale || Boolean(pending.review.tags.modes[pending.policy].blocked) || pending.review.picture?.status === 'error'}
          onClick={() => void commit()}>{pending.uncertain ? t("character_import.retry_reviewed_character_import") : t("character_import.import")}</button>
        {!pending.uncertain && <button type="button" className="quiet" disabled={working || busy} onClick={() => { attempt.current++; analysisAbort.current?.abort(); setPending(null); setError(''); }}>{t("character_import.cancel")}</button>}
      </TagImportActions>
    </div>}{error && !pending?.uncertain && <LibraryImportError message={error} source={source} disabled={busy || working} replace={!pending} />}
    {error && pending?.uncertain && <WarningDialog message={msg('character_import.the_acknowledgement_is_uncertain_the_import_may')} close={() => setError('')}
      actions={() => <button type="button" className="secondary" disabled={working || busy}
        onClick={() => void commit()}>{t("character_import.retry_reviewed_character_import")}</button>}>
      <p>{formatMessage(error)}</p>
    </WarningDialog>}
    </section>}
  </>;
}
