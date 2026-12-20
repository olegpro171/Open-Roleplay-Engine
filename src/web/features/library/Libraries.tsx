import { FadingLabel } from '../../ui/controls/FadingLabel';
import type { RunCommand } from '../../workspace/sync/useWorkspaceCommands';
import { LoreDiagnostics } from '../../workspace/context/LoreDiagnostics';
import type { LibraryCategory, LibraryDestination, SetupParticipant, SetupReturn } from '../../workspace/library/library-navigation';
import { LibraryCreateActions, type ImportFailure } from './LibraryCreateActions';
import { LibraryChats, LibraryRecords } from './LibraryLists';
import { useLibraryBrowse } from './useLibraryBrowse';
import { useLibraryEditorSession } from './useLibraryEditorSession';
import { LibraryEditorHost } from './LibraryEditorHost';
import type { LibraryNotice } from './library-editing';
import { Fragment, useEffect, useRef, useState } from 'react';
import { LibraryHeader, libraryIcons } from './LibraryHeader';
import { actionShortcutProps } from '../../platform/input/action-shortcuts';
import { sectionKeys, useLibraryShortcuts } from './library-shortcuts';
import { LibraryImportError } from '../../ui/files/LibraryImport';
import { LibrarySearchField } from '../../ui/controls/LibrarySearchField';
import { t, useLocale } from '../../localization/localization';
import { searchLibraryLabel, sortLibraryLabel, libraryLabel } from '../../localization/localization-labels';
import { sortOptions } from '../../workspace/library/library-sorting';
import type { ChatPreviewAppearance } from '../../ui/text/ChatTextPreview';
import type { ChatDefaultsStatus } from '../../../shared/chat-defaults';
import { LibraryDeletionDialog, readDeletionRetry, type LibraryDeletionTarget } from './LibraryDeletionDialog';
import { WarningActions, WarningDialog } from '../../ui/dialogs/WarningDialog';
import { PresetUpdateDot } from '../../ui/PresetUpdateDot';
import type { LibrarySnapshot } from '../../../shared/library';
import { ConnectionFileDialog, type ConnectionFileAction } from './connections/ConnectionFileDialog';
import { EditorActionsTarget } from '../../ui/editors/EditorActions';
import type { LeaveEditor } from '../../ui/editors/EditorLeaveGuard';
import { TagFilterMenu } from './characters/Tags';
import { Dropdown } from '../../ui/controls/Dropdown';
import type { LoreDiagnostic } from '../../../shared/lorebook';
import type { LibraryDraft } from './library-draft';

const libraryCategories = ['chats', 'characters', 'personas', 'lorebooks', 'prompts', 'connections', 'contexts'] as const satisfies readonly LibraryCategory[];

function lastLibrarySection(): LibraryCategory {
  try {
    const value = localStorage.getItem('roleplay-library-section');
    return libraryCategories.find(category => category === value) ?? 'chats';
  } catch { return 'chats'; }
}

export function Libraries({ desktop, library, defaults, appearance, currentBranchId, branchSelections, busy, run, reconcileChange, openChat, openNewChat, initialTarget, recoveredDraft, leaveEditor, clearDraft, setupFinished }: {
  desktop: boolean;
  library: LibrarySnapshot;
  defaults: ChatDefaultsStatus;
  appearance: ChatPreviewAppearance;
  currentBranchId: string | null;
  branchSelections: ReadonlyMap<string, string>;
  busy: boolean;
  run: RunCommand;
  reconcileChange: () => Promise<boolean>;
  openChat: (id: string, destination?: 'story' | 'settings') => void;
  openNewChat: () => void;
  initialTarget?: LibraryDestination | null;
  recoveredDraft: LibraryDraft | null;
  leaveEditor: LeaveEditor;
  clearDraft: () => void;
  setupFinished: (destination: SetupReturn, participant?: SetupParticipant) => void;
}) {
  useLocale();
  const [section, setSection] = useState<LibraryCategory>(recoveredDraft?.editor.kind ?? initialTarget?.kind ?? lastLibrarySection);
  useEffect(() => {
    try { localStorage.setItem('roleplay-library-section', section); }
    catch { /* Navigation still works when browser storage is unavailable. */ }
  }, [section]);
  const [warning, setWarning] = useState<LibraryNotice | null>(null);
  const editor = useLibraryEditorSession({ library, section, setSection, initialTarget, recoveredDraft,
    leaveEditor, clearDraft, setupFinished, setWarning });
  const { panel, editorOpen, closeEditor, create } = editor;
  const browse = useLibraryBrowse(library, section);
  const { search, setSearch, sort, changeSort, filters, setFilters } = browse;
  const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(null);
  const layout = useRef<HTMLElement>(null);
  useLibraryShortcuts(layout, editorOpen);
  const categoryTrigger = useRef<HTMLButtonElement>(null);
  const [deletion, setDeletion] = useState<LibraryDeletionTarget | null>(() => readDeletionRetry()?.target ?? null);
  const [connectionFile, setConnectionFile] = useState<ConnectionFileAction | null>(null);
  const [diagnostics, setDiagnostics] = useState<LoreDiagnostic[]>([]);
  const [importFailure, setImportFailure] = useState<ImportFailure | null>(null);

  function changeSection(kind: LibraryCategory, returnFocus?: HTMLElement) {
    leaveEditor(() => {
      setSection(kind);
      setImportFailure(null);
      closeEditor();
      setDiagnostics([]);
    }, { returnFocus });
  }
  const categoryOptions = libraryCategories.map(kind => {
    const hasUpdate = (kind === 'prompts' || kind === 'contexts')
      && library[kind].some(item => library.builtinPresets?.[item.id]?.updateAvailable);
    return { value: kind, label: libraryLabel(kind), leading: libraryIcons[kind],
      description: hasUpdate ? t('builtin_presets.available') : undefined, trailing: hasUpdate ? <PresetUpdateDot /> : undefined };
  });
  const currentCategory = categoryOptions.find(option => option.value === section);
  const emptyGuide = library[section].length === 0 &&
    (section === 'characters' || section === 'personas' || section === 'lorebooks' || section === 'connections')
    ? `libraries.empty_${section}` as const : null;

  return <EditorActionsTarget.Provider value={actionsTarget}>
    <div className="library-workspace">
      <main ref={layout} className="library-layout">
        <aside className="library-sidebar">
          <div className="library-navigation">
            <p className="eyebrow">{t("libraries.your_libraries")}</p>
            <nav className="library-tabs" aria-label={t("libraries.library_categories")}>
              {categoryOptions.map(({ value: kind, label, leading, description, trailing }) => <button
                type="button"
                {...actionShortcutProps(sectionKeys[kind])}
                aria-pressed={section === kind}
                aria-description={description}
                title={description}
                key={kind}
                disabled={busy && editorOpen}
                onClick={event => changeSection(kind, event.currentTarget.getClientRects().length ? event.currentTarget : categoryTrigger.current ?? undefined)}
              >{leading}<span>{label}{trailing}</span></button>)}
            </nav>
          </div>
          <div className="library-editor-target" ref={setActionsTarget} />
        </aside>
        {/* Keep the heading mounted so the picker retains focus when the category changes. */}
        <section ref={panel} className="document-panel library-panel" aria-labelledby="library-heading">
          <LibraryHeader editing={editorOpen}>
            <h1 id="library-heading" aria-label={libraryLabel(section)}>
              <span className="library-desktop-heading"><FadingLabel className="library-heading-label" label={libraryLabel(section)} />{currentCategory?.trailing}</span>
              <Dropdown presentation="heading" triggerRef={categoryTrigger} aria-label={t('libraries.library_categories')} minMenuWidth={280}
                value={section} disabled={busy && editorOpen}
                options={categoryOptions}
                onChange={value => {
                  const kind = libraryCategories.find(category => category === value);
                  if (kind && kind !== section) changeSection(kind, categoryTrigger.current ?? undefined);
                }} />
            </h1>
            <Fragment key={section}>
              <LibraryCreateActions section={section} library={library} busy={busy} run={run} editorOpen={editorOpen}
                create={create} openNewChat={openNewChat} openChat={openChat} setConnectionFile={setConnectionFile}
                setDiagnostics={setDiagnostics} setWarning={setWarning} setImportFailure={setImportFailure} />
              {!editorOpen && (!emptyGuide || section === 'characters') && <div className="library-browse-controls">
                {!emptyGuide && <LibrarySearchField label={searchLibraryLabel(section)} placeholder={t('libraries.search_short')} value={search} change={setSearch} />}
                {section === 'characters' && <TagFilterMenu library={library} busy={busy} run={run} selected={filters} change={setFilters} />}
                {!emptyGuide && <div className="library-sort"><Dropdown aria-label={sortLibraryLabel(section)} value={sort} onChange={changeSort} options={sortOptions(section)} fitOptionLabels compactIcon="SortDescending" /></div>}
              </div>}
            </Fragment>
          </LibraryHeader>
          <Fragment key={section}>
            {!editorOpen && emptyGuide && <p className="muted library-empty-guide">{t(emptyGuide)}</p>}
            <WarningActions><LoreDiagnostics diagnostics={diagnostics} /></WarningActions>
            {!editorOpen && importFailure?.section === section && <LibraryImportError message={importFailure.message} />}
            {warning && <WarningDialog {...warning} close={() => setWarning(null)} />}
            {section === 'chats'
              ? <LibraryChats library={library} browse={browse} busy={busy} run={run} currentBranchId={currentBranchId}
                  branchSelections={branchSelections} openChat={openChat} />
              : editorOpen
                ? <LibraryEditorHost session={editor} library={library} desktop={desktop} appearance={appearance}
                    filters={filters} busy={busy} run={run} setWarning={setWarning} />
                : <LibraryRecords library={library} browse={browse} busy={busy} run={run} section={section} defaults={defaults}
                    emptyGuide={Boolean(emptyGuide)} editRecord={editor.editRecord} setWarning={setWarning}
                    setDeletion={setDeletion} setConnectionFile={setConnectionFile} />}
          </Fragment>
        </section>
      </main>
      {deletion && <LibraryDeletionDialog target={deletion}
        name={library[deletion.kind].find(item => item.id === deletion.id)?.name} dates={library.dates}
        busy={busy} run={run} cancel={() => setDeletion(null)} complete={() => setDeletion(null)} />}
      {connectionFile && <ConnectionFileDialog desktop={desktop} action={connectionFile}
        cancel={() => setConnectionFile(null)} complete={kind => {
          setConnectionFile(null);
          if (kind === 'import') void reconcileChange();
        }} />}
    </div>
  </EditorActionsTarget.Provider>;
}
