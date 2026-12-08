export function pruneWindowsBuilds(home: string): void;
export function pruneDevelopmentBuilds(home: string, current: { id: string; runtime: string }): void;
export function unexpectedBuildFile(application: string): string | undefined;
