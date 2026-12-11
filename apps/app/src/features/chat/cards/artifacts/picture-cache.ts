/**
 * A picture your Sylo made, on this device: its WebP is the body `artifact_get` answers (base64 text, up to ~700 KB), so a card does not ask on
 * every render. One ask per picture at a time, spaced under the connection's 30 reads a minute (rule 438, shared by every card and tile), and the
 * answer is kept for the session, the least recently used let go past a few megabytes. An ask whose card has left the screen before its turn is dropped.
 *
 *   usePictureUri(picture)        // { phase: loading | ready | failed | gone, uri, retry }: the data address to draw, once it is there
 *   pictureFile(id, title)        // the .webp as a file for Share and Download, or null when it can't be had
 *   holdPicture(id)               // keeps an ask alive for an action that is not a card on screen; returns how to let go
 *   forgetMadePictures()          // the session ended: nothing of the person's pictures stays
 */
import { useEffect, useState } from "react";

import { useAskAgainWhenOpen } from "../../../../core/chat/ask-again";
import { createPacer, pictureBytes, pictureUri } from "../../../../core/chat/pictures";

import { fileName } from "./names";
import { artifactSource } from "./source";

/** Reads a minute this app spends on pictures, under the 30 the connection allows, so a document opened meanwhile still gets through. */
const PER_MINUTE = 24;
/** Base64 characters kept: about 12 pictures of the largest size. */
const KEEP_CHARS = 8_000_000;

type Kept = { version: number; text: string; uri: string };
type Outcome = { kind: "ready"; kept: Kept } | { kind: "gone" } | { kind: "failed" } | { kind: "dropped" };

const kept = new Map<string, Kept>();
const flights = new Map<string, Promise<Outcome>>();
const interest = new Map<string, number>();
let heldChars = 0;
let pace = createPacer({ limit: PER_MINUTE, windowMs: 60_000, now: () => Date.now(), sleep: (ms) => new Promise((done) => setTimeout(done, ms)) });

/** Lets go of every picture held and every ask waiting: the session ended, so the next person finds none of the last one's. A test gives a clock of its own. */
export function forgetMadePictures(clock?: Parameters<typeof createPacer>[0]): void {
  kept.clear();
  flights.clear();
  interest.clear();
  heldChars = 0;
  if (clock) {
    pace = createPacer(clock);
  }
}

export function holdPicture(id: string): () => void {
  interest.set(id, (interest.get(id) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (interest.get(id) ?? 1) - 1;
    if (left <= 0) interest.delete(id);
    else interest.set(id, left);
  };
}

function keep(id: string, entry: Kept): void {
  const old = kept.get(id);
  if (old) heldChars -= old.text.length;
  kept.delete(id);
  kept.set(id, entry);
  heldChars += entry.text.length;
  for (const [oldest, value] of kept) {
    if (heldChars <= KEEP_CHARS || kept.size <= 1) break;
    kept.delete(oldest);
    heldChars -= value.text.length;
  }
}

/** The picture asked of your Sylo, or the copy held when it is at least `version`. */
export function loadPicture(id: string, version?: number): Promise<Outcome> {
  const have = kept.get(id);
  if (have && (version === undefined || have.version >= version)) {
    // used again: the last to go
    keep(id, have);
    return Promise.resolve({ kind: "ready", kept: have });
  }
  const flying = flights.get(id);
  if (flying !== undefined) return flying;
  const flight = (async (): Promise<Outcome> => {
    await pace();
    if (!interest.has(id)) return { kind: "dropped" };
    const answer = await artifactSource.body(id, have?.version);
    if (answer.kind === "text") {
      const uri = pictureUri(answer.text);
      if (uri === undefined) return { kind: "failed" };
      const entry = { version: answer.version, text: answer.text, uri };
      keep(id, entry);
      return { kind: "ready", kept: entry };
    }
    if (answer.kind === "unchanged" && have) return { kind: "ready", kept: have };
    return answer.kind === "refused" && answer.code === "not_found" ? { kind: "gone" } : { kind: "failed" };
  })().finally(() => flights.delete(id));
  flights.set(id, flight);
  return flight;
}

export type PictureView = { phase: "loading" | "ready" | "failed" | "gone"; uri: string | undefined; retry: () => void };

type Subject = { id: string; version?: number; body?: string };

/** The data address of a picture to draw. `wanted` false asks for nothing (a tile far off screen). A body the card carries (the samples) is used as it is. */
export function usePictureUri(subject: Subject, wanted = true): PictureView {
  const { id, version, body } = subject;
  const inline = body === undefined ? undefined : pictureUri(body);
  const held = kept.get(id);
  const [view, setView] = useState<{ phase: PictureView["phase"]; uri: string | undefined }>(() =>
    inline !== undefined ? { phase: "ready", uri: inline } : held ? { phase: "ready", uri: held.uri } : { phase: "loading", uri: undefined },
  );
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (inline !== undefined || !wanted) return;
    let live = true;
    const release = holdPicture(id);
    if (attempt > 0) setView((v) => ({ phase: "loading", uri: v.uri }));
    void loadPicture(id, version).then((outcome) => {
      if (!live) return;
      if (outcome.kind === "ready") setView({ phase: "ready", uri: outcome.kept.uri });
      else if (outcome.kind === "gone") setView({ phase: "gone", uri: undefined });
      else if (outcome.kind === "failed") setView((v) => ({ phase: "failed", uri: v.uri }));
      else if (outcome.kind === "dropped") setAttempt((n) => n + 1);
    });
    return () => {
      live = false;
      release();
    };
  }, [id, version, inline, wanted, attempt]);

  // a picture that couldn't be had for a passing reason (the connection coming back, no keys yet, busy) is asked for again by the one rule every reader
  // follows (rule 444, core/chat/ask-again.ts): when the connection opens, and twice while it stays open. Only `gone` is final.
  useAskAgainWhenOpen(inline !== undefined || !wanted ? "idle" : view.phase, () => setAttempt((n) => n + 1), artifactSource.onOpen);

  return inline !== undefined ? { phase: "ready", uri: inline, retry: () => undefined } : { ...view, retry: () => setAttempt((n) => n + 1) };
}

/** The picture as a .webp file for Share and Download, or null when its words can't be had or don't decode. */
export async function pictureFile(subject: Subject, title: string): Promise<{ name: string; mime: string; bytes: Uint8Array } | null> {
  const release = holdPicture(subject.id);
  try {
    const text = subject.body ?? (await askedText(subject));
    const bytes = text === undefined ? undefined : pictureBytes(text);
    return bytes === undefined ? null : { name: fileName(title, "webp"), mime: "image/webp", bytes };
  } finally {
    release();
  }
}

async function askedText(subject: Subject): Promise<string | undefined> {
  const outcome = await loadPicture(subject.id, subject.version);
  return outcome.kind === "ready" ? outcome.kept.text : undefined;
}
