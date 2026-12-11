/**
 * The files a session's reply links to, opened where the reply is read: a tap on `[sync-fix.md](docs/sync-fix.md)` fetches the file from the Mac that holds
 * it and shows it in the chat's own viewers (a picture in the lightbox; a document, code, text, table or PDF in the file preview). While it comes, or when
 * it can't, the viewer is already open and says so (the right side panel on a wide window, as the file preview is, so the file's place never changes while it comes). Mounted by the thread; the opener that starts it belongs to that thread (`fileOpenerOf`, handed to its scope and
 * to the file it shows), and nothing outside the thread can reach it (../../fx/file-link.ts).
 */
import { memo, useEffect } from "react";
import { LocalLightbox } from "@/features/chat/attachments/Lightbox";
import { FilePreview, type PreviewFile } from "@/features/chat/attachments/preview/FilePreview";
import { fractionOf } from "@/features/chat/attachments/preview/loading";
import type { Pending } from "@/features/chat/attachments/preview/Pending";
import type { LocalPicture } from "@/features/chat/attachments/viewer";
import { type FileLinkOpener, FileLinks } from "@/fx/file-link";
import { useBackEntry } from "./data/historyEntry";
import { FolderView } from "./FolderView";
import { isPicture, mimeOf } from "./files";
import type { Session } from "./model";
import { type Opened, useFilePreview } from "./preview";
import type { ListedEntry } from "./source";

/** The opener of one session's thread: a link in its words opens the file from that session's computer and folders. `session` is read when the link is tapped. */
export function fileOpenerOf(session: () => Session | undefined): FileLinkOpener {
  return (path, from, options) => {
    const of = session();
    if (of !== undefined) useFilePreview.getState().open(of, path, from, options);
  };
}

export const FileHost = memo(function FileHost({ session, openFile }: { session: Session | undefined; openFile: FileLinkOpener }) {
  const opened = useFilePreview((s) => s.opened);
  const close = useFilePreview((s) => s.close);
  const retry = useFilePreview((s) => s.retry);
  const enter = useFilePreview((s) => s.enter);
  const back = useFilePreview((s) => s.back);
  const key = session?.key;
  // a file or folder on show is a place Back leaves, not the app
  useBackEntry(opened.phase !== "idle", close);
  // a file open for a session is closed when the thread moves to another or goes
  useEffect(() => {
    if (key === undefined) return;
    return () => close();
  }, [key, close]);
  // the file's own links (a Markdown file linking to its neighbour) open with this thread's opener too
  return (
    <FileLinks value={openFile}>
      <Opening
        opened={opened}
        onClose={close}
        onRetry={retry}
        {...(session === undefined ? null : { onEnter: (entry) => enter(session, entry), onBack: () => back(session) })}
      />
    </FileLinks>
  );
});

/**
 * The panel is open from the tap: the file's own preview (or the lightbox, for a picture) with its title and bones while the file comes, the words of why not
 * when it can't, and the file when it has come. One component through all of it, so the panel does not close and open again as the file arrives.
 */
export function Opening({
  opened,
  onClose,
  onRetry,
  onEnter,
  onBack,
}: {
  opened: Opened;
  onClose: () => void;
  onRetry?: () => void;
  /** A row of a folder's listing was tapped. */
  onEnter?: (entry: ListedEntry) => void;
  /** One step back: to the folder above, or from a file opened out of a folder to that folder. */
  onBack?: () => void;
}) {
  if (opened.phase === "idle") return null;
  // how far the file has come, once the host has said how long it is (bytes of bytes, or parts of parts)
  const fraction = opened.phase === "loading" ? fractionOf(opened.got, opened.parts) : undefined;
  const pendingOf = (): Pending =>
    opened.phase === "failed"
      ? { phase: "failed", words: opened.words, ...(opened.again && onRetry !== undefined ? { onRetry } : {}) }
      : { phase: "loading", ...(fraction === undefined ? {} : { fraction }) };
  if (opened.phase === "folder" || ((opened.phase === "loading" || opened.phase === "failed") && opened.folder !== undefined)) {
    const back = opened.phase === "folder" ? opened.back.length > 0 : (opened.folder?.back.length ?? 0) > 0;
    return (
      <FolderView
        name={opened.name}
        {...(opened.phase === "folder" ? { page: opened } : { pending: pendingOf() })}
        canGoBack={back && onBack !== undefined}
        onOpen={(entry) => onEnter?.(entry)}
        onBack={() => onBack?.()}
        onClose={onClose}
      />
    );
  }
  // a file opened out of a folder returns to it when it is closed; any other file closes
  const leave =
    (opened.phase === "ready" || opened.phase === "loading" || opened.phase === "failed") && opened.from !== undefined && onBack !== undefined
      ? onBack
      : onClose;
  const picture = opened.phase === "ready" ? opened.picture : isPicture(opened.name);
  const pending: Pending | undefined = opened.phase === "loading" || opened.phase === "failed" ? pendingOf() : undefined;
  if (picture) {
    const id = String(opened.id);
    const shown: LocalPicture =
      opened.phase === "ready" ? { id, name: opened.name, uri: opened.held.uri } : { id, name: opened.name, wait: pending ?? { phase: "loading" } };
    return <LocalLightbox pictures={[shown]} startId={id} onClose={leave} />;
  }
  const file: PreviewFile =
    opened.phase === "ready"
      ? { name: opened.name, mime: opened.mime, size: opened.size, source: opened.held.source, folder: opened.folder }
      : { name: opened.name, mime: mimeOf(opened.name), size: 0, source: undefined };
  return <FilePreview file={file} onClose={leave} {...(pending === undefined ? {} : { pending })} />;
}
