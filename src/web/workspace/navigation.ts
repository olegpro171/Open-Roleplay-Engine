export const destinations = ['story', 'library', 'data'] as const;
export type WorkspaceDestination = (typeof destinations)[number];
export type ChatTool = 'settings' | 'request' | 'memory';
export type WorkspaceTab = WorkspaceDestination | ChatTool;
// New chat can occupy Story without discarding the current branch selection.
export type WorkspaceView = WorkspaceTab | 'new-chat';
