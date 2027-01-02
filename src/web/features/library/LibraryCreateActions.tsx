import { fileBase64 } from '../../platform/files';
import type { RunCommand } from '../../workspace/sync/useWorkspaceCommands';
import type { LibraryCategory } from '../../workspace/library/library-navigation';
import type { LibraryNotice } from './library-editing';
import { useRef, useState } from 'react';
import { LibraryCreateButton } from './LibraryHeader';
import { readImportedPrompt } from './presets/import-prompt';
import { parseLibraryJson } from './library-import-json';
import { LibraryImport, LibraryImportError, useLibraryImportSource } from '../../ui/files/LibraryImport';
import { type MessageText, LocalizedError, errorText, t, message as msg, useLocale } from '../../localization/localization';
import { newLibraryLabel } from '../../localization/localization-labels';
import { newId } from '../../platform/uuid';
import type { WorkspaceLibrary } from '../../../shared/library';
import { TranscriptImport } from '../../workspace/TranscriptImport';
import { CharacterImport } from './characters/CharacterImport';
import type { ConnectionFileAction } from './connections/ConnectionFileDialog';
import { api, ApiError } from '../../platform/api';
import type { LoreDiagnostic } from '../../../shared/lorebook';
import { LorebookImport } from './lorebooks/LorebookEditor';


type Props = {
  section: LibraryCategory;
  library: WorkspaceLibrary;
  editorOpen: boolean;
  busy: boolean;
  run: RunCommand;
  create: () => void;
  openNewChat: () => void;
  openChat: (id: string, destination: 'settings') => void;
  setConnectionFile: (action: ConnectionFileAction) => void;
  setWarning: (notice: LibraryNotice) => void;
  setDiagnostics: (messages: LoreDiagnostic[]) => void;
};

export function LibraryCreateActions({
  section, library, editorOpen, busy, run, create, openNewChat, openChat, setConnectionFile, setWarning, setDiagnostics,
}: Props) {
  useLocale();
  const [failure, setImportFailure] = useState<MessageText | null>(null);
  const source = useLibraryImportSource();
  const presetImportTrigger = useRef<HTMLButtonElement>(null);

  async function importFile<T>(read: () => Promise<T>, commit: (value: T) => Promise<void>) {
    setImportFailure(null);
    let committed = false;
    const refreshed = await run(async () => {
      let value: T;
      try { value = await read(); }
      catch (error) { setImportFailure(errorText(error)); return; }
      try {
        await commit(value);
        committed = true;
      }
      catch (error) {
        if (!(error instanceof ApiError) || (error.status !== 400 && error.status !== 422)) throw error;
        setImportFailure(errorText(error));
      }
    });
    return committed && refreshed;
  }

  return <>
    {section === 'chats' && <div className="actions library-toolbar" role="group" aria-label={t("character_import.library_actions")}>
      <LibraryCreateButton label={newLibraryLabel(section)} disabled={busy} onClick={openNewChat} />
      <TranscriptImport libraryShortcut destination={{ kind: 'chat', library }} disabled={busy} created={id => openChat(id, 'settings')} />
    </div>}
    {!editorOpen && section !== 'chats' && section !== 'characters' && section !== 'lorebooks' && <div className="actions library-toolbar" role="group" aria-label={t("character_import.library_actions")}>
      <LibraryCreateButton label={newLibraryLabel(section)} disabled={busy} onClick={create} />
      {section === 'connections' && <LibraryImport libraryShortcut label={t('connection_files.import_button')} description={t('library_import.connection_description')} accept=".oreconnection,application/octet-stream" disabled={busy} onChange={event => {
        const file = event.target.files?.[0]; event.target.value = '';
        if (file) setConnectionFile({ kind: 'import', file, revision: library.revision });
      }} />}
      {section === 'personas' && <LibraryImport source={source} libraryShortcut label={t("libraries.import_personas")} description={t('library_import.persona_description')} accept=".json" disabled={busy} onChange={async e => {
        const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
        await importFile(async () => {
          if (file.size > 2_000_000) throw new LocalizedError(msg("libraries.card_imports_are_limited_to_2_mb"));
          return fileBase64(file);
        }, async base64 => {
          const result = await api<{ diagnostics?: LoreDiagnostic[] }>('/library/import', 'POST', { revision: library.revision, requestId: newId(), kind: section, base64 });
          setDiagnostics(result.diagnostics ?? []);
        });
      }} />}
      {(section === 'prompts' || section === 'contexts') && <LibraryImport source={source} libraryShortcut
        label={t("libraries.import", { value: section === 'contexts' ? t("interface.context_preset") : t("interface.prompt_preset") })}
        description={t(section === 'contexts' ? 'library_import.context_description' : 'library_import.prompt_description')}
        accept=".json" disabled={busy} triggerRef={presetImportTrigger} onChange={async event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file) return;
          const returnFocus = presetImportTrigger.current;
          let usedChatConnection = false;
          const saved = await importFile(async () => {
            if (file.size > 1_000_000) throw new LocalizedError(msg("libraries.preset_file_is_too_large"));
            const value = parseLibraryJson(await file.text());
            return section === 'prompts' ? readImportedPrompt(value) : value;
          }, async value => {
            if (section === 'prompts') {
              await api('/library', 'POST', { kind: section, revision: library.revision, data: value });
            } else {
              const result = await api<{ usedChatConnection: boolean }>('/library/contexts/import', 'POST', { revision: library.revision, data: value });
              usedChatConnection = result.usedChatConnection;
            }
          });
          if (saved && usedChatConnection) setWarning({ message: msg('library_import.context_connection_missing'), returnFocus });
        }} />}
    </div>}
    {!editorOpen && failure && <LibraryImportError message={failure} source={source} disabled={busy} />}
    {!editorOpen && section === 'lorebooks' && <LorebookImport leadingAction={<LibraryCreateButton label={t('libraries.new_lorebook')} disabled={busy} onClick={create} />} revision={library.revision} busy={busy} run={run} />}
    {section === 'characters' && <CharacterImport hidden={editorOpen} leadingAction={<LibraryCreateButton label={t('libraries.new_character')} disabled={busy} onClick={create} />} revision={library.revision} busy={busy} run={run} imported={(result, missing) => {
      if (missing) setWarning({ message: msg("libraries.the_original_import_was_saved_but_its") });
      setDiagnostics(result.diagnostics);
    }} />}
  </>;
}
