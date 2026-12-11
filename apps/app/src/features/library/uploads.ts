/**
 * Uploads from this device (capability `drive_folders`): each picked file is read, checked against its SHA-256 and sent in parts; the strip over the Drive shows
 * what is going, with Cancel, and a failure in plain words with Try again. Three at a time (the connection's own limit); the rest wait.
 */

import { t } from "@lingui/core/macro";
import { create } from "zustand";
import { MOCK } from "@/api";
import { type DriveCode, fileUpload } from "@/core/files/files";
import { fileMedia } from "@/core/files/kind";
import { driveFullTitle, storageWords } from "@/core/files/storage-words";
import { liveChat, subscribeLive } from "@/features/chat/live-chat";
import { uniqueName } from "./drive-tree";
import { useLibrary } from "./store";
import { itemFromFile } from "./stored";
import type { ThumbSource } from "./thumb/make-at-upload";
import { uploadThumbs } from "./thumb/thumbs";

/** What a picker hands over: the bytes are read only when the upload's turn comes. */
export type PickedFile = {
  name: string;
  size: number;
  read: () => Promise<Uint8Array>;
  /** The bytes from `from` to `to` without the rest, which lets a file past 10 MiB be uploaded by piece (capability `drive_big_files`). */
  slice?: (from: number, to: number) => Promise<Uint8Array>;
  /** Deletes the copy the picker made in the app's cache (a phone's chooser copies each file there). Set on phones, and called once what was read has been sealed into Locked, or failed. */
  discard?: () => void;
  kind?: "photo" | "file";
  /** What the device read of a picture before sending (pixels, date taken, ms epoch) and of a PDF (pages). */
  w?: number;
  h?: number;
  taken?: number;
  pages?: number;
  /** Where the device can make its thumbnail from (./thumb/make-at-upload.ts): its copy in the app's cache, or the browser's file, with the type it says. */
  thumbFrom?: ThumbSource;
};

export type UploadJob = {
  id: string;
  name: string;
  size: number;
  sent: number;
  folder: string | null;
  state: "waiting" | "sending" | "done" | "failed";
  /** Why it failed, in the person's words (the Drive full, "Couldn’t upload. Try again."). */
  words?: string;
};

export const useUploads = create<{ jobs: UploadJob[] }>(() => ({ jobs: [] }));

/** The uploads at once on a connection (`MAX_OPEN_UPLOADS` in the protocol). */
export const MAX_AT_ONCE = 3;
/** A finished upload leaves the strip by itself after this. */
export const DONE_LINGER_MS = 4_000;
/** The sample build's upload takes about this long. */
export const SAMPLE_UPLOAD_MS = 1_200;
const SAMPLE_STEPS = 6;

/** Why an upload failed, in the person's words. */
export function uploadWords(code: DriveCode, big = liveChat()?.chat.takesBigFiles === true): string {
  switch (code) {
    case "full":
      return driveFullTitle();
    case "too_large":
      return storageWords("too_large", { limit: big ? "5 GB" : "10 MB" }) ?? t`That file is too large`;
    default:
      return t`Couldn’t upload. Try again.`;
  }
}

type Held = { file: PickedFile; abort?: AbortController; timers: ReturnType<typeof setTimeout>[] };
const held = new Map<string, Held>();
let made = 0;

const patch = (id: string, change: Partial<UploadJob>) => useUploads.setState((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...change } : j)) }));
const drop = (id: string) => {
  const one = held.get(id);
  if (one) {
    for (const timer of one.timers) clearTimeout(timer);
    one.abort?.abort();
  }
  held.delete(id);
  useUploads.setState((s) => ({ jobs: s.jobs.filter((j) => j.id !== id) }));
};

/** Starts the waiting jobs while fewer than `MAX_AT_ONCE` are sending. */
function pump(): void {
  for (;;) {
    const { jobs } = useUploads.getState();
    if (jobs.filter((j) => j.state === "sending").length >= MAX_AT_ONCE) return;
    const next = jobs.find((j) => j.state === "waiting");
    if (!next) return;
    patch(next.id, { state: "sending", sent: 0 });
    void run(next.id, next.folder);
  }
}

function finish(id: string, outcome: { ok: true } | { ok: false; words: string }): void {
  const one = held.get(id);
  if (!one) return;
  one.abort = undefined;
  if (outcome.ok) {
    patch(id, { state: "done", sent: one.file.size });
    one.timers.push(setTimeout(() => drop(id), DONE_LINGER_MS));
  } else {
    patch(id, { state: "failed", words: outcome.words });
  }
  pump();
}

/** A cold start (a fresh install, a phone just back) has no live connection for a moment: the upload waits this long for one before it says it can't. */
const CONNECT_MS = 10_000;
/** An upload that comes back `unavailable` this soon never got going (the connection was still opening): it is sent once more, after the pause. */
const COLD_MS = 5_000;
const COLD_PAUSE_MS = 2_000;

function liveChatSoon(signal: AbortSignal): Promise<NonNullable<ReturnType<typeof liveChat>>["chat"] | undefined> {
  const now = liveChat();
  if (now) return Promise.resolve(now.chat);
  return new Promise((resolve) => {
    let off = (): void => undefined;
    const end = (chat: NonNullable<ReturnType<typeof liveChat>>["chat"] | undefined) => {
      clearTimeout(timer);
      off();
      signal.removeEventListener("abort", stop);
      resolve(chat);
    };
    const stop = () => end(undefined);
    const timer = setTimeout(stop, CONNECT_MS);
    signal.addEventListener("abort", stop);
    off = subscribeLive(() => {
      const chat = liveChat()?.chat;
      if (chat) end(chat);
    });
  });
}

async function run(id: string, folder: string | null, again = true): Promise<void> {
  const one = held.get(id);
  if (!one) return;
  if (MOCK) {
    sampleRun(id, folder, one);
    return;
  }
  const abort = new AbortController();
  one.abort = abort;
  const began = Date.now();
  try {
    const chat = await liveChatSoon(abort.signal);
    if (!chat) {
      if (!abort.signal.aborted) finish(id, { ok: false, words: uploadWords("unavailable") });
      return;
    }
    const answer = await fileUpload(chat, one.file, { folder, signal: abort.signal, onProgress: (sent) => patch(id, { sent }) });
    // a cancel dropped the job while it was in flight: nothing more to say of it
    if (abort.signal.aborted || !held.has(id)) return;
    if (!answer.ok && answer.code === "unavailable" && again && Date.now() - began < COLD_MS) {
      patch(id, { sent: 0 });
      await new Promise<void>((resolve) => one.timers.push(setTimeout(resolve, COLD_PAUSE_MS)));
      if (abort.signal.aborted || !held.has(id)) return;
      return run(id, folder, false);
    }
    finish(id, answer.ok ? { ok: true } : { ok: false, words: uploadWords(answer.code) });
    // the thumbnail is made once the Drive has the file, and never holds up the strip
    if (answer.ok && answer.id !== undefined && answer.sha256 !== undefined) void uploadThumbs.afterUpload(one.file, { id: answer.id, sha256: answer.sha256 });
  } catch {
    if (!abort.signal.aborted) finish(id, { ok: false, words: uploadWords("unavailable") });
  }
}

/** The sample build: progress over about a second, then the file is in the Drive as one added from a device. */
function sampleRun(id: string, folder: string | null, one: Held): void {
  const { size } = one.file;
  for (let step = 1; step <= SAMPLE_STEPS; step += 1) {
    one.timers.push(
      setTimeout(
        () => {
          if (step < SAMPLE_STEPS) {
            patch(id, { sent: Math.round((size * step) / SAMPLE_STEPS) });
            return;
          }
          addSample(one.file, folder);
          finish(id, { ok: true });
        },
        Math.round((SAMPLE_UPLOAD_MS * step) / SAMPLE_STEPS),
      ),
    );
  }
}

function addSample(file: PickedFile, folder: string | null): void {
  const now = Date.now();
  const { items } = useLibrary.getState();
  const name = uniqueName(
    file.name,
    items.filter((i) => (i.inFolder ?? null) === folder).map((i) => ("file" in i && i.file ? i.file.name : i.title)),
  );
  made += 1;
  const item = itemFromFile({
    id: `f${`up${made}`.padEnd(21, "A")}`,
    name,
    media: file.kind === "photo" ? "image/jpeg" : fileMedia({ name, media: "application/octet-stream" }),
    size: file.size,
    sha256: "A".repeat(43),
    source: { kind: "device" },
    at: new Date(now).toISOString(),
    waiting: false,
    words: false,
    ...(file.w === undefined || file.h === undefined ? {} : { w: file.w, h: file.h }),
    ...(file.pages === undefined ? {} : { pages: file.pages }),
    ...(file.taken === undefined ? {} : { taken: new Date(file.taken).toISOString() }),
  });
  // a sample file has no stored bytes to fetch: it shows as the samples do (./sample-source.ts answers any id)
  useLibrary.setState({ items: [{ ...item, ...(folder === null ? {} : { inFolder: folder }) }, ...items] });
}

/** Adds each file to the queue, into `folder` (`null`: the top). */
export function startUploads(files: readonly PickedFile[], folder: string | null): void {
  const jobs: UploadJob[] = files.map((file) => {
    made += 1;
    const id = `upload-${made}`;
    held.set(id, { file, timers: [] });
    return { id, name: file.name, size: file.size, sent: 0, folder, state: "waiting" };
  });
  useUploads.setState((s) => ({ jobs: [...s.jobs, ...jobs] }));
  pump();
}

/** Stops an upload (what was sent is let go) and takes it off the strip. */
export function cancelUpload(id: string): void {
  drop(id);
  pump();
}

/** Puts a failed upload at the back of the queue again. */
export function retryUpload(id: string): void {
  const job = useUploads.getState().jobs.find((j) => j.id === id);
  if (!job || job.state !== "failed") return;
  const { words: _words, ...rest } = job;
  useUploads.setState((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...rest, state: "waiting", sent: 0 } : j)) }));
  pump();
}

/** Takes a finished or failed upload off the strip. */
export function dismissUpload(id: string): void {
  drop(id);
}
