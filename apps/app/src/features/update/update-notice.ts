// The web build has no system notification for an update: it reloads itself (use-web-reload.ts). The phones take update-notice.native.ts.
export function announceUpdate(_app: string, _build: number): Promise<void> {
  return Promise.resolve();
}
