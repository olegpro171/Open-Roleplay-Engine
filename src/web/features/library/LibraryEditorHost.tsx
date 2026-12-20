import type { RunCommand } from '../../workspace/sync/useWorkspaceCommands';
import type { LibraryEditorSession } from './useLibraryEditorSession';
import type { LibraryNotice } from './library-editing';
import { lazy, Suspense } from 'react';
import { LibraryEditor } from './LibraryEditor';
import { StaleLibraryDraft } from './LibraryDraft';
import { t, message as msg, useLocale } from '../../localization/localization';
import { sortLibraryRecords } from '../../workspace/library/library-sorting';
import type { ChatPreviewAppearance } from '../../ui/text/ChatTextPreview';
import type { LibrarySnapshot } from '../../../shared/library';
import { CharacterEditor } from './characters/CharacterEditor';
import { matchesCharacterTags } from '../../../shared/tags';
import { LorebookEditor } from './lorebooks/LorebookEditor';

const ConnectionEditor = lazy(() => import('./connections/ConnectionEditor').then(module => ({ default: module.ConnectionEditor })));

type Props = {
  session: LibraryEditorSession;
  library: LibrarySnapshot;
  desktop: boolean;
  appearance: ChatPreviewAppearance;
  filters: string[];
  busy: boolean;
  run: RunCommand;
  setWarning: (notice: LibraryNotice) => void;
};

export function LibraryEditorHost({ session, library, desktop, appearance, filters, busy, run, setWarning }: Props) {
  useLocale();
  const { editing: initial, recovery, staleRecovery, editorVisit, cancelEditor, openBook, extracted, saveComplete } = session;
  if (staleRecovery) return <StaleLibraryDraft draft={staleRecovery} close={cancelEditor} />;
  if (!initial) return null;
  const recovered = recovery?.editor;
  const hold = busy || session.awaitingSave;
  if (initial.kind === 'characters' && 'personality' in initial.data) {
    return <CharacterEditor key={(initial.id ?? 'new-character') + ':' + editorVisit} initial={{ ...initial, data: initial.data, startTab: initial.view?.kind === 'characters' ? initial.view.tab : undefined }}
      recovered={recovered?.kind === 'characters' ? recovered : undefined} library={library} appearance={appearance} busy={hold} run={run}
      close={cancelEditor} openBook={openBook}
      saved={(receipt, keepOpen, tab, savedTags) => {
        if (!keepOpen && !matchesCharacterTags(new Set(savedTags), filters)) setWarning({ message: msg('libraries.saved_character_hidden') });
        saveComplete(receipt, keepOpen, { kind: 'characters', id: receipt.id }, { kind: 'characters', tab });
      }}
      extracted={extracted} />;
  }
  if (initial.kind === 'lorebooks' && 'entries' in initial.data) {
    return <LorebookEditor key={(initial.id ?? 'new-lorebook') + ':' + editorVisit} initial={{ ...initial, data: initial.data, startView: initial.view?.kind === 'lorebooks' ? initial.view.view : undefined }}
      recovered={recovered?.kind === 'lorebooks' ? recovered : undefined} currentRevision={library.revision}
      busy={hold} run={run} close={cancelEditor} committed={(receipt, keepOpen, view) => saveComplete(receipt, keepOpen, undefined, { kind: 'lorebooks', view })} />;
  }
  if ('personality' in initial.data || 'entries' in initial.data) return null;
  const key = (initial.id ?? initial.kind) + ':' + editorVisit;
  const shared = { currentRevision: library.revision, busy: hold, run, close: cancelEditor };
  if ('endpoint' in initial.data) {
    return <Suspense fallback={<p role="status">{t('application_settings.loading_record')}</p>}>
      <ConnectionEditor {...shared} desktop={desktop} key={key} initial={{ ...initial, data: initial.data }}
        recovered={recovered?.kind === 'connections' ? recovered : undefined}
        committed={(receipt, keepOpen, view) => saveComplete(receipt, keepOpen, undefined, view)} />
    </Suspense>;
  }
  const restored = recovered?.kind === 'contexts' || recovered?.kind === 'prompts' || recovered?.kind === 'personas' ? recovered : undefined;
  return <LibraryEditor {...shared} key={key} initial={{ ...initial, data: initial.data }} recovered={restored} appearance={appearance}
    connections={initial.kind === 'contexts' ? sortLibraryRecords(library.connections, 'connections', library.dates) : []}
    committed={(receipt, keepOpen, view) => saveComplete(receipt, keepOpen,
      initial.kind === 'personas' ? { kind: 'personas', id: receipt.id } : undefined, view)} />;
}
