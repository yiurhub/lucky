export function useMonitorAgent(): string | null { return null; }
export function toggleWatch(): void {}

// watch/unwatch stub — `commands/watch.ts` and `commands/unwatch.ts` import
// these to flip the monitor pane. Lucky has no watch feature, so the
// functions no-op; the names are kept so the command dispatch compiles.
export function watch(_path?: string): void {}
export function unwatch(_path?: string): void {}
