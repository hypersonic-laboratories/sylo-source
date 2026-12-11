/** Changes are the desktop app's window alone (./changes.web.ts): a phone has none. */
export type Review =
  | { readonly repo: false; readonly installed: boolean }
  | { readonly repo: true; readonly root: string; readonly prefix: string; readonly status: string; readonly numstat: string };

export function readReview(_folder: string): Promise<Review | undefined> {
  return Promise.resolve(undefined);
}

export function readDiff(_folder: string, _path: string, _untracked: boolean): Promise<string | undefined> {
  return Promise.resolve(undefined);
}
