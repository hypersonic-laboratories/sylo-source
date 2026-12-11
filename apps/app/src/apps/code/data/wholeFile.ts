/** A file a link names, in one ask on the data plane: the path is the ref, the Mac resolves it inside the session's folders and refuses what lies outside them. */
import type { Fetched } from "../files";
import type { Session } from "../model";
import { getTransport, streamPathFor } from "./transport";
import { watchOf } from "./watch";

const lastSegment = (path: string): string => path.split("/").filter(Boolean).pop() ?? path;

export function wholeFile(
  session: Session,
  path: string,
  progress: (bytes: number, of: number | undefined) => void,
  signal?: AbortSignal,
): Promise<Fetched> | undefined {
  const transport = getTransport();
  const watch = watchOf(session);
  if (transport === undefined || watch === undefined || !streamPathFor(session.hostId)) return undefined;
  // not kept sealed: the file at a path changes, a picture by hash does not
  return transport
    .blob(watch, { id: `path:${path}` }, progress, signal)
    .then(
      (got): Fetched =>
        got.ok
          ? { ok: true, name: lastSegment(path), size: got.bytes.length, bytes: got.bytes }
          : { ok: false, code: got.code, ...(got.detail === undefined ? null : { detail: got.detail }) },
    );
}
