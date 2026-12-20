import type { LibraryCategory, LibraryDestination, SetupParticipant, SetupReturn } from '../../workspace/library/library-navigation';
import { type LibraryNotice, type LibraryEditing, type LibraryEditorView, newEditor, savedEditor } from './library-editing';
import { useEffect, useLayoutEffect, useRef, useState, type MouseEventHandler } from 'react';
import { libraryScroller } from './LibraryHeader';
import type { LibrarySaveReceipt } from './LibraryDraft';
import { message as msg } from '../../localization/localization';
import type { LibrarySnapshot } from '../../../shared/library';
import type { LeaveEditor } from '../../ui/editors/EditorLeaveGuard';
import { datasetEpoch } from '../../platform/api';
import type { LibraryDraft } from './library-draft';

type Options = {
  library: LibrarySnapshot;
  section: LibraryCategory;
  setSection: (section: LibraryCategory) => void;
  initialTarget?: LibraryDestination | null;
  recoveredDraft: LibraryDraft | null;
  leaveEditor: LeaveEditor;
  clearDraft: () => void;
  setupFinished: (destination: SetupReturn, participant?: SetupParticipant) => void;
  setWarning: (notice: LibraryNotice) => void;
};

export function useLibraryEditorSession({
  library, section, setSection, initialTarget, recoveredDraft, leaveEditor, clearDraft, setupFinished, setWarning,
}: Options) {
  const [recovery, setRecovery] = useState(recoveredDraft);
  const [editing, setEditing] = useState<LibraryEditing | null>(() => {
    if (recovery) {
      const { kind, id, revision } = recovery.editor;
      if (recovery.epoch !== datasetEpoch() || revision !== library.revision) return null;
      const returnTo = 'returnTo' in recovery.editor ? recovery.editor.returnTo : undefined;
      if (id) return savedEditor(library, kind, id, returnTo);
      return { ...newEditor(kind, revision), returnTo };
    }
    if (!initialTarget) return null;
    if ('id' in initialTarget) {
      const returnTo = 'returnTo' in initialTarget ? initialTarget.returnTo : undefined;
      return savedEditor(library, initialTarget.kind, initialTarget.id, returnTo);
    }
    if (initialTarget.action === 'create') return { ...newEditor(initialTarget.kind, library.revision), returnTo: initialTarget.returnTo };
    return null;
  });
  const staleRecovery = !editing && recovery;
  const editorOpen = Boolean(editing || staleRecovery);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [keptSave, setKeptSave] = useState<{ editor: LibraryEditing; receipt: LibrarySaveReceipt; view?: LibraryEditorView } | null>(null);
  const [editorVisit, setEditorVisit] = useState(0);
  // A Save in place receipt can arrive before its library notification.
  // Remount with the confirmed record only if this editor is still selected.
  useLayoutEffect(() => {
    if (!keptSave || editing !== keptSave.editor) return;
    if (library.revision < keptSave.receipt.libraryRevision) return;
    const saved = savedEditor(library, editing.kind, keptSave.receipt.id, editing.returnTo);
    setKeptSave(null);
    if (!saved) return;
    clearDraft();
    setRecovery(null);
    setEditorVisit(visit => visit + 1);
    setEditing({ ...saved, listScrollTop: editing.listScrollTop, view: keptSave.view });
  }, [keptSave, editing, library, clearDraft]);
  function closeEditor() {
    if (!mounted.current) return;
    clearDraft();
    setRecovery(null);
    setEditing(null);
    setKeptSave(null);
  }
  function finishEditor(participant?: SetupParticipant) {
    if (!mounted.current) return;
    closeEditor();
    const destination = editing?.returnTo ?? (recovery && 'returnTo' in recovery.editor ? recovery.editor.returnTo : undefined);
    if (destination) setupFinished(destination, participant);
  }
  const cancelEditor: MouseEventHandler<HTMLButtonElement> = event => leaveEditor(() => finishEditor(), { returnFocus: event.currentTarget });

  const panel = useRef<HTMLElement>(null);
  const lastCommittedEditor = useRef(editing);
  const previousSection = useRef(section);
  useLayoutEffect(() => {
    const closedEditor = lastCommittedEditor.current;
    const changedSection = previousSection.current !== section;
    lastCommittedEditor.current = editing;
    previousSection.current = section;
    if (!closedEditor || editing) {
      if (changedSection) libraryScroller(panel.current)?.scrollTo({ left: 0, top: 0, behavior: 'instant' });
      return;
    }
    const scroller = libraryScroller(panel.current);
    if (!scroller) return;
    const top = closedEditor.kind === section ? closedEditor.listScrollTop ?? 0 : 0;
    const overflow = scroller.style.overflow;
    // Stop editor momentum for one frame before restoring the list. Keep
    // classic scrollbar gutters during that frame: clip would discard them.
    scroller.style.overflow = scroller.offsetWidth > scroller.clientWidth ? 'hidden' : 'clip';
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        scroller.style.overflow = overflow;
        scroller.scrollTo({ left: 0, top, behavior: 'instant' });
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      scroller.style.overflow = overflow;
    };
  }, [editing, section]);

  const [pendingBook, setPendingBook] = useState<string | null>(null);
  useEffect(() => {
    if (!pendingBook) return;
    const book = savedEditor(library, 'lorebooks', pendingBook);
    if (!book) return;
    setSection('lorebooks');
    setEditing(book);
    setPendingBook(null);
  }, [pendingBook, library, setSection]);
  function openBook(id: string, returnFocus: HTMLElement) {
    const book = savedEditor(library, 'lorebooks', id);
    if (!book) { setWarning({ message: msg("libraries.the_lorebook_is_not_yet_loaded_reopen") }); return; }
    leaveEditor(() => {
      setRecovery(null);
      setSection('lorebooks');
      setEditing(book);
    }, { returnFocus });
  }
  function create() {
    if (section !== 'chats') setEditing(newEditor(section, library.revision));
  }
  function editRecord(id: string) {
    if (section === 'chats') return;
    const editor = savedEditor(library, section, id);
    if (!editor) return;
    setEditing({ ...editor, listScrollTop: libraryScroller(panel.current)?.scrollTop });
  }

  function extracted(id: string) {
    closeEditor();
    setSection('lorebooks');
    setPendingBook(id);
  }

  function saveComplete(receipt: LibrarySaveReceipt, keepOpen: boolean, participant?: SetupParticipant, view?: LibraryEditorView) {
    if (!editing || !mounted.current || lastCommittedEditor.current !== editing) return;
    if (keepOpen) setKeptSave({ editor: editing, receipt, view });
    else finishEditor(participant);
  }

  return {
    panel, editing, recovery, staleRecovery, editorOpen, editorVisit, awaitingSave: Boolean(editing && keptSave?.editor === editing),
    create, editRecord, closeEditor, cancelEditor, openBook, extracted, saveComplete,
  };
}

export type LibraryEditorSession = ReturnType<typeof useLibraryEditorSession>;
