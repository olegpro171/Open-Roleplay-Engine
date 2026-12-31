import { NumberDraftContext, type useNumberDraft } from '../../ui/controls/NumberInput';
import type { RunCommand } from '../../workspace/sync/useWorkspaceCommands';
import { type ReactNode, useId, type FormEvent, type MouseEventHandler } from 'react';
import type { LibraryEditing, LibraryEditorView } from './library-editing';
import { type LibrarySaveReceipt, CopyLibraryDraft, LibraryDraftNotice, useLibraryEditorDraft } from './LibraryDraft';
import { SaveInPlaceShortcut, savesInPlace } from '../../ui/editors/SaveInPlaceShortcut';
import { finishEditorFieldOnEnter } from '../../ui/editors/editor-field-keys';
import { libraryEditorTitle } from '../../localization/localization-labels';
import { message as msg, useLocale } from '../../localization/localization';
import { ConditionWarning } from '../../ui/dialogs/WarningDialog';
import { saveMemoryCleanupCopy, useMemoryCleanup } from '../../workspace/context/MemoryCleanupReview';
import { EditorActions } from '../../ui/editors/EditorActions';
import { api } from '../../platform/api';
import type { DraftOf, LibraryEditorDraft } from './library-draft';

type RecordDraft = Exclude<LibraryEditorDraft, { kind: 'characters' | 'lorebooks' }>;
type PlainDraft = Exclude<RecordDraft, { kind: 'connections' }>;

export type RecordEditorProps<Kind extends RecordDraft['kind']> = {
  initial: LibraryEditing<Kind>;
  recovered?: DraftOf<Kind>;
  currentRevision: number;
  busy: boolean;
  run: RunCommand;
  close: MouseEventHandler<HTMLButtonElement>;
  committed: (receipt: LibrarySaveReceipt, keepOpen: boolean, view?: LibraryEditorView) => void;
};

type Props = {
  dirty: boolean;
  numberDraft: ReturnType<typeof useNumberDraft>;
  blocked?: boolean;
  view?: LibraryEditorView;
  children: ReactNode;
} & ({
  editor: RecordEditorProps<'connections'>;
  draft: DraftOf<'connections'>;
  prepareConnection: (form: HTMLFormElement) => { data: DraftOf<'connections'>['data']; apiKey?: string } | undefined;
} | {
  editor: RecordEditorProps<PlainDraft['kind']>;
  draft: PlainDraft;
  prepareConnection?: never;
});

// Draft persistence only receives the recoverable fields. Validate transient
// inputs (including a newly typed API key) when submitting the visible form.
export function RecordEditorForm({ editor, draft, dirty, numberDraft, blocked, view, prepareConnection, children }: Props) {
  useLocale();
  const { initial, recovered, currentRevision, busy, run, close, committed } = editor;
  const formId = useId();
  const storageError = useLibraryEditorDraft(draft, dirty);
  const stale = initial.revision !== currentRevision;
  const saveDisabled = busy || stale || Boolean(blocked);
  const reviewMemoryCleanup = useMemoryCleanup(run, initial.id);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const keepOpen = savesInPlace(e);
    if (saveDisabled || (keepOpen && initial.id && !dirty)) return;
    const connection = prepareConnection?.(e.currentTarget);
    if (initial.kind === 'connections' && !connection) return;
    let receipt: LibrarySaveReceipt | undefined;
    const saved = () => { if (receipt) committed(receipt, keepOpen, view); };
    if (initial.kind === 'contexts' && initial.id && draft.kind === 'contexts'
      && (draft.data.batchSize !== initial.data.batchSize || draft.data.promotionGroup !== initial.data.promotionGroup)) {
      const id = initial.id;
      const body = { revision: initial.revision, data: draft.data };
      await reviewMemoryCleanup({
        path: `/library/contexts/${id}/impact`, body, copy: saveMemoryCleanupCopy(), alwaysConfirm: true,
        commit: async memoryImpactToken => { receipt = await api<LibrarySaveReceipt>(`/library/${id}`, 'PUT', { ...body, kind: 'contexts', memoryImpactToken }); },
        saved,
      });
      return;
    }
    if (await run(async () => {
      receipt = await api<LibrarySaveReceipt>(initial.id ? `/library/${initial.id}` : '/library', initial.id ? 'PUT' : 'POST', {
        revision: initial.revision, kind: initial.kind, data: connection?.data ?? draft.data,
        ...(initial.kind === 'connections' && connection?.apiKey !== undefined ? { apiKey: connection.apiKey } : {}),
      });
    })) saved();
  }

  return <NumberDraftContext.Provider value={numberDraft}>
    <form id={formId} onKeyDown={finishEditorFieldOnEnter} onSubmit={e => void save(e)}>
      <SaveInPlaceShortcut formId={formId} enabled={!saveDisabled && (!initial.id || dirty)} />
      <LibraryDraftNotice recovered={recovered} storageError={storageError} />
      <fieldset disabled={busy} className={draft.kind === 'personas' ? 'persona-editor' : 'tabbed-library-editor'}>
        <legend className="sr-only">{libraryEditorTitle(initial.kind, Boolean(initial.id))}</legend>
        {children}
      </fieldset>
      {stale && <ConditionWarning deferred={busy} message={msg('libraries.the_library_changed_close_this_editor_and')} />}
      {stale && !busy && dirty && <CopyLibraryDraft editor={draft} />}
      <EditorActions formId={formId} disabled={saveDisabled} cancelDisabled={busy} close={close} />
    </form>
  </NumberDraftContext.Provider>;
}
