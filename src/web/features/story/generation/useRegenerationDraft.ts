import { useEffect, useRef, useState } from 'react';
import { regenerationDraftSaveSchema, regenerationDraftSchema, type RegenerationDraft, type RegenerationDraftSave } from '../../../../shared/regeneration-draft';
import { api, ApiError, datasetChanged, datasetEpoch } from '../../../platform/api';

const recoveryKey = (chatId: string) => `ore-regeneration-draft:${datasetEpoch()}:${chatId}`;

// Unlike settings, competing edits to this single field cannot be merged.
// Keep the local edit until the server confirms it or the player resolves a conflict.
export class RegenerationEditor {
  private readonly key: string;
  private readonly path: string;
  private remote: RegenerationDraft | null = null;
  private pending: RegenerationDraftSave | null = null;
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private readNeeded = false;
  private announcedRevision = -1;
  private opened = false;
  private render?: () => void;
  private failed = false;
  private storageFailed = false;

  constructor(chatId: string, readonly turnId: string, private report: () => void,
    private isCurrent: (editor: RegenerationEditor) => boolean) {
    this.key = recoveryKey(chatId);
    this.path = `/chats/${encodeURIComponent(chatId)}/regeneration-draft`;
    try {
      const saved = regenerationDraftSaveSchema.safeParse(JSON.parse(sessionStorage.getItem(this.key) ?? 'null'));
      if (saved.success && saved.data.turnId === turnId) this.pending = saved.data;
    } catch { /* Session storage is optional. */ }
  }

  get text() { return this.pending?.text ?? this.remote?.text ?? ''; }
  get savedText() { return this.remote?.text ?? ''; }
  get loaded() { return this.opened; }
  get ready() { return this.active && this.remote?.turnId === this.turnId; }
  private get active() { return !datasetChanged() && this.isCurrent(this); }
  get conflict() { return Boolean(this.pending && this.remote && this.pending.baseRevision !== this.remote.revision); }
  get error() { return this.failed; }
  get unsaved() { return Boolean(this.pending); }
  get warning() { return this.unsaved && (this.failed || this.conflict || this.storageFailed); }

  open(render: () => void) {
    this.opened = false;
    this.render = render;
    this.refresh();
    const visible = () => {
      if (document.visibilityState === 'hidden') void this.flush();
      else this.refresh();
    };
    document.addEventListener('visibilitychange', visible);
    return () => {
      document.removeEventListener('visibilitychange', visible);
      this.opened = false;
      this.render = undefined;
      if (this.pending && !this.failed) void this.flush();
    };
  }

  refresh(revision?: number) {
    if (!this.render && !this.pending) return;
    if (revision === undefined) this.readNeeded = true;
    else {
      if (revision <= (this.remote?.revision ?? -1)) return;
      this.announcedRevision = Math.max(revision, this.announcedRevision);
    }
    void this.flush();
  }

  private keep(edit: RegenerationDraftSave | null) {
    this.pending = edit;
    try {
      if (edit) sessionStorage.setItem(this.key, JSON.stringify(edit));
      else sessionStorage.removeItem(this.key);
      this.storageFailed = false;
    } catch { this.storageFailed = true; }
    this.render?.();
  }

  change(text: string) {
    if (!this.remote || !this.ready) return;
    this.keep({ turnId: this.turnId, baseRevision: this.pending?.baseRevision ?? this.remote.revision, text });
    clearTimeout(this.timer);
    if (!this.conflict && !this.failed) this.timer = setTimeout(() => void this.flush(), 400);
  }

  resolve(useLocal: boolean) {
    if (!this.remote || !this.pending) return;
    this.keep(useLocal ? { ...this.pending, baseRevision: this.remote.revision } : null);
    this.report();
    if (useLocal) void this.flush();
  }

  flush() {
    clearTimeout(this.timer);
    if (!this.running) {
      this.running = this.sync().finally(() => {
        this.running = undefined;
        this.render?.();
        this.report();
      });
    }
    return this.running;
  }

  private async sync() {
    try {
      while (this.active) {
        if (this.readNeeded || this.announcedRevision > (this.remote?.revision ?? -1)) {
          this.readNeeded = false;
          this.announcedRevision = -1;
          const remote = regenerationDraftSchema.parse(await api(this.path, 'GET', undefined, AbortSignal.timeout(10_000)));
          if (!this.active) return;
          // A notification or a reopen during this read needs a fresh snapshot.
          if (this.readNeeded || this.announcedRevision > remote.revision) continue;
          this.opened = Boolean(this.render);
          this.failed = remote.turnId !== this.turnId;
          this.remote = this.failed ? null : remote;
          // A Send followed by Delete can expose the very same turn again.
          if (this.pending && (this.failed || this.pending.baseRevision < remote.targetRevision || this.pending.text === remote.text)) {
            this.keep(null);
          }
          this.render?.();
        }
        const edit = this.pending;
        if (!edit || this.conflict || !this.ready || this.failed) return;
        try {
          const saved = regenerationDraftSchema.parse(await api(this.path, 'PUT', edit, AbortSignal.timeout(10_000)));
          if (!this.active) return;
          this.remote = saved;
          // Typing during a save belongs to the next revision, including a revert.
          this.keep(this.pending === edit ? null : { ...edit, text: this.text, baseRevision: saved.revision });
        } catch (error) {
          if (!(error instanceof ApiError && error.code === 'regeneration_draft_changed')) throw error;
          this.readNeeded = true;
        }
      }
    } catch {
      if (!this.active) return;
      this.opened = Boolean(this.render);
      this.failed = true;
    }
  }
}

export function useRegenerationDraft(chatId: string | null, turnId: string | null) {
  const entries = useRef(new Map<string, RegenerationEditor>());
  const [, render] = useState(0);
  let editor = chatId ? entries.current.get(chatId) : undefined;
  if (chatId && turnId && editor?.turnId !== turnId) {
    editor = new RegenerationEditor(chatId, turnId, () => render(value => value + 1), entry => entries.current.get(chatId) === entry);
    entries.current.set(chatId, editor);
  }
  useEffect(() => {
    if (!chatId) return;
    if (!turnId) entries.current.delete(chatId);
    if (turnId && editor?.unsaved) editor.refresh();
    else {
      // Drop this tab's recovery copy only once Story confirms the target changed.
      try { sessionStorage.removeItem(recoveryKey(chatId)); } catch { /* Storage is optional. */ }
    }
  }, [chatId, turnId, editor]);
  useEffect(() => {
    for (const [id, entry] of entries.current) {
      if (id !== chatId && !entry.unsaved) entries.current.delete(id);
    }
  });
  return turnId ? editor : undefined;
}
