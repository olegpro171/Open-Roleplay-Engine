import type { RunCommand } from '../../workspace/sync/useWorkspaceCommands';
import { InlineNotice } from '../../ui/InlineNotice';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { summaryFileBytes, summaryImportPreviewSchema, type SummaryImportPreview } from '../../../shared/summary-file';
import { ActionMenu } from '../../ui/controls/ActionMenu';
import { api, ApiError, datasetChanged } from '../../platform/api';
import { openModal } from '../../ui/dialogs/dialog-focus';
import { startDownload } from '../../platform/downloads';
import { Icon } from '../../ui/Icon';
import { LibraryImport } from '../../ui/files/LibraryImport';
import { errorText, LocalizedError, message, t, useLocale, type MessageText } from '../../localization/localization';
import { ModalDialog } from '../../ui/dialogs/ModalDialog';
import { DialogActions } from '../../ui/dialogs/DialogActions';


export function SummaryFiles({ branchId, revision, hasSelection, disabled, importLocked, run, replaced }: {
  branchId: string; revision: number; hasSelection: boolean; disabled: boolean; importLocked: boolean; run: RunCommand; replaced: () => void;
}) {
  useLocale();
  const [selection, setSelection] = useState<{ file: File; revision: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const path = `/chats/${encodeURIComponent(branchId)}/context/summaries`;
  const exportSummaries = (format: 'json' | 'text') => run(async () => {
    startDownload(await api(`${path}/export`, 'POST', { revision, format }));
  });
  return <>
    <LibraryImport label={t('summary_file.import')} description={t('summary_file.file_help')} accept=".json"
      inputLabel={t('summary_file.input')} disabled={disabled || importLocked} onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) setSelection({ file, revision });
      }} renderTrigger={chooseFile => <ActionMenu showLabel triggerIcon="FolderOutline" label={t('summary_file.actions')} disabled={disabled} revision={revision} triggerRef={trigger}>
        <button className="secondary" type="button" role="menuitem" tabIndex={-1} onClick={() => void exportSummaries('json')}>
          <Icon name="Upload" />{t('summary_file.export')}
        </button>
        <button className="secondary" type="button" role="menuitem" tabIndex={-1} disabled={!hasSelection} onClick={() => void exportSummaries('text')}>
          <Icon name="Upload" />{t('summary_file.export_text')}
        </button>
        <button className="secondary" type="button" role="menuitem" tabIndex={-1} disabled={importLocked} onClick={chooseFile}>
          <Icon name="Import" />{t('summary_file.import')}
        </button>
      </ActionMenu>} />
    {selection && <SummaryImportReview file={selection.file} path={`${path}/import`} revision={selection.revision}
      current={selection.revision === revision} blocked={importLocked} close={() => setSelection(null)}
      returnFocus={trigger.current} run={run} replaced={() => {
        setSelection(null);
        replaced();
      }} />}
  </>;
}

function SummaryImportReview({ file, path, revision, current, blocked, close, returnFocus, run, replaced }: {
  file: File; path: string; revision: number; current: boolean; blocked: boolean; close: () => void;
  returnFocus: HTMLElement | null; run: RunCommand; replaced: () => void;
}) {
  useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const description = useId();
  const lifetime = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  const [saving, setSaving] = useState(false);
  const [review, setReview] = useState<{ file: unknown; preview: SummaryImportPreview } | null>(null);
  const [failure, setFailure] = useState<{ message: MessageText; uncertain?: true } | null>(null);
  useLayoutEffect(() => openModal(dialog.current, returnFocus), []);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    async function inspect() {
      try {
        if (file.size > summaryFileBytes) throw new LocalizedError(message('summary_file.too_large'));
        const bytes = await file.arrayBuffer();
        if (controller.signal.aborted) return;
        let data: unknown;
        try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
        catch { throw new LocalizedError(message('summary_file.invalid_file')); }
        const preview = summaryImportPreviewSchema.parse(await api(path, 'POST', { revision, file: data }, controller.signal));
        if (!controller.signal.aborted && !datasetChanged()) setReview({ file: data, preview });
      } catch (cause) {
        if (!controller.signal.aborted) setFailure({ message: errorText(cause, message('summary_file.read_failed')) });
      }
    }
    void inspect();
    return () => controller.abort();
  }, [file, path, revision]);

  async function replace() {
    const controller = lifetime.current;
    if (!review || !current || blocked || failure?.uncertain || submitting.current || datasetChanged() || !controller) return;
    submitting.current = true;
    setSaving(true);
    setFailure(null);
    try {
      await run(async () => {
        try {
          await api(path, 'POST', { revision, file: review.file, token: review.preview.token }, controller.signal);
          if (!controller.signal.aborted && !datasetChanged()) replaced();
        } catch (cause) {
          if (!controller.signal.aborted) {
            const mayHaveCommitted = !(cause instanceof ApiError) || cause.status >= 500;
            setFailure(mayHaveCommitted ? { message: message('summary_file.save_uncertain'), uncertain: true }
              : { message: errorText(cause) });
          }
          // Reconcile through App after an ambiguous response as well as a save.
        }
      });
    } finally {
      submitting.current = false;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return createPortal(<ModalDialog ref={dialog} className="confirmation-dialog library-import-dialog transcript-import-dialog"
    aria-labelledby={heading} aria-describedby={review ? description : undefined} onDismiss={() => { if (!submitting.current) close(); }}>
    <h2 id={heading}>{t('summary_file.review')}</h2>
    <p dir="auto">{file.name}</p>
    <div className="import-review-body">
      {!review && !failure && current && <p className="import-review-loading" role="status">{t('summary_file.checking')}</p>}
      {review && <>
        <p id={description}>{t('summary_file.replace_description')}</p>
        <div className="budget">
          <span>{t('summary_file.version_counts', { existing: review.preview.existingVersions, incoming: review.preview.importedVersions })}</span>
          <span>{t('summary_file.archived_count', { count: review.preview.archivedTurns })}</span>
        </div>
      </>}
      {failure && <InlineNotice message={failure.message} />}
      {!current && !saving && !failure && <InlineNotice message={t('summary_file.review_changed')} />}
      {saving && <p role="status">{t('summary_file.replacing')}</p>}
    </div>
    <DialogActions cancel={<button type="button" className="secondary" disabled={saving} onClick={close}>{t('character_import.cancel')}</button>}>
      {(review || !failure && current) && <button type="button" className="danger" disabled={!review || saving || !current || blocked || failure?.uncertain} onClick={() => void replace()}>
        {t('summary_file.replace')}
      </button>}
    </DialogActions>
  </ModalDialog>, document.body);
}
