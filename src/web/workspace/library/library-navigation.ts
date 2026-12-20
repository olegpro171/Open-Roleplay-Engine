import type { LibraryKind } from '../../../shared/library';
import { z } from 'zod';

export type LibraryCategory = LibraryKind | 'chats';
export const setupReturn = z.enum(['story', 'settings', 'memory']);
export type SetupReturn = z.infer<typeof setupReturn>;

export type LibraryTarget = { kind: 'prompts' | 'characters' | 'lorebooks' | 'contexts'; id: string };
export type SetupLibrary = 'connections' | 'characters' | 'personas';
export type SetupParticipant = { kind: 'characters' | 'personas'; id: string };
export type LibraryDestination = LibraryTarget
  | { kind: LibraryCategory; action: 'browse' }
  | { kind: SetupLibrary; action: 'create'; returnTo: SetupReturn }
  | { kind: 'connections'; id: string; action: 'pricing'; returnTo: 'memory' }
  | (SetupParticipant & { action: 'edit'; returnTo: 'story' });
