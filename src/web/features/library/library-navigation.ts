import type { LibraryKind } from '../../../shared/library';
import type { SetupReturn } from './library-draft';

export type LibraryTarget = { kind: 'prompts' | 'characters' | 'lorebooks' | 'contexts'; id: string };
export type SetupLibrary = 'connections' | 'characters' | 'personas';
export type SetupParticipant = { kind: 'characters' | 'personas'; id: string };
export type LibraryDestination = LibraryTarget
  | { kind: LibraryKind | 'chats'; action: 'browse' }
  | { kind: SetupLibrary; action: 'create'; returnTo: SetupReturn }
  | { kind: 'connections'; id: string; action: 'pricing'; returnTo: 'memory' }
  | (SetupParticipant & { action: 'edit'; returnTo: 'story' });
