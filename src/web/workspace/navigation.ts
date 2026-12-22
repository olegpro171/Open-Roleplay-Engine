export const destinations = ['story', 'library', 'data'] as const;
export type WorkspaceDestination = (typeof destinations)[number];
export const workspaceLabelKeys = { story: 'app.story', library: 'app.libraries', data: 'app.settings' } as const;
export type ChatTool = 'settings' | 'request' | 'memory';
export type WorkspaceTab = WorkspaceDestination | ChatTool;
// New chat can occupy Story without discarding the current branch selection.
export type WorkspaceView = WorkspaceTab | 'new-chat';
