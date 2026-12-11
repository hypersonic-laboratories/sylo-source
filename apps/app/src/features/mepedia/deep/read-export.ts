/**
 * Reads what the person chose (an export's zip, its JSON, a Hermes session file; one or several) into what is sent: on this device, and nowhere
 * else. The files are opened here, the rest of the archive is never read past its names, and the person's own words with the dates they were said,
 * and the start of the reply each answers (./history), go on to your Sylo as a source of their own kind; to a Sylo that keeps them, with the other side's
 * answers too (`answered`, read only when asked for: the screen reads the files again for it at Start, where the connection said `history_replies`).
 *
 *   const result = await readExport(files, (p) => …);   // { kind: "ok", service, history } | { kind: "failed", why }
 *
 * - A zip is opened by its listing alone; of its files only the conversations, memories and activity are read, one at a time, so the most
 *   held at once is the largest of them.
 * - Nothing is written, kept or logged: not the names of the files, nor a word of what is in them.
 */
import { t } from "@lingui/core/macro";

import { adapterFor } from "./adapters";
import { type Bundle, bundleToTaken, clearTaken, listZip, mergeBundles, newTally, type Part, readBytes } from "./bundle";
import { isWanted, take } from "./chats";
import { type DryRun, dryRun } from "./dry-run";
import type { ReadOptions, Service, Taken } from "./formats";
import { type History, historyOf, MAX_HISTORY_BYTES } from "./history";
import { ORIGIN_OF_SERVICE } from "./steps";
import type { ReadProgress } from "./words";
import { type ByteSource, looksLikeZip, MAX_ENTRY_BYTES, openZip, ZipProblem } from "./zip";

export type { ReadProgress };
export { isWanted };

export type ReadFailure = "not_an_export" | "nothing_of_yours" | "too_big" | "too_long" | "damaged" | "unreadable";

export type ReadResult =
  | {
      kind: "ok";
      service: Service;
      /** The body sent to a Sylo that did not say `history_replies`, and the one whose counts the screen shows. */
      history: History;
      /**
       * The same body with the other side's answers (`a`), sent instead where the connection said `history_replies`: made only when asked for (`answers`),
       * and none when the export holds no answer.
       */
      answered?: History;
      files: number;
      dry?: DryRun;
    }
  | { kind: "failed"; why: ReadFailure };

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** The person's own day, `YYYY-MM-DD`: a note dated after it is a plan, not a day that happened. */
export function localDay(now: number): string {
  const at = new Date(now);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
}

/**
 * `as` is the app the person said the files are from. A file's shape decides who it is from (a Claude export picked under ChatGPT is still Claude's);
 * `as` only names conversations of a shape no app owns, so a Muse download picked under Muse is read as Muse's.
 */
export async function readExport(
  files: readonly ByteSource[],
  onProgress?: (progress: ReadProgress) => void,
  as?: Service,
  now: number = Date.now(),
  options: ReadOptions = {},
): Promise<ReadResult> {
  // the answers are read, and their body made, only for a Sylo that takes them: on any other import they cost nothing
  const asked = options.answers === true;
  const found: Taken[] = [];
  // how many secret-looking lines each conversation file lost, to be counted in the dry run when the file is a pack's own chats
  const lost = new Map<Taken, number>();
  const keep = (taken: Taken | undefined): void => {
    if (taken === undefined) return;
    const out = clearTaken(taken);
    lost.set(out.taken, out.dropped);
    found.push(out.taken);
  };
  const bundles: Bundle[] = [];
  const decoder = new TextDecoder();
  try {
    for (const [index, source] of files.entries()) {
      const file = index + 1;
      if (await looksLikeZip(source)) {
        const zip = await openZip(source);
        const adapter = adapterFor(zip.entries.map((entry) => entry.name));
        if (adapter !== undefined) {
          const listing = listZip(zip.entries);
          const bundle = await adapter.read(zip, listing, {
            today: localDay(now),
            answers: asked,
            onPart: (part, parts) => onProgress?.({ file, files: files.length, part, parts }),
          });
          bundles.push(bundle);
          continue;
        }
        // the same vetting as a pack: climbing names, links and bombs are left and counted. Only the files wanted are listed, and a pack's limits on how
        // many entries and how large a file are widened to what an export of conversations holds (a picture for each, a file of every chat).
        const listing = listZip(
          zip.entries.filter((entry) => isWanted(entry.name)),
          { entries: Number.POSITIVE_INFINITY, file: MAX_ENTRY_BYTES },
        );
        const wanted = listing.items;
        const tally = newTally();
        for (const [part, item] of wanted.entries()) {
          onProgress?.({ file, files: files.length, part: part + 1, parts: wanted.length });
          await tick();
          const bytes = await readBytes(zip, item, tally, MAX_ENTRY_BYTES);
          if (bytes !== undefined) keep(take(decoder.decode(bytes), item.path, options));
        }
        if (listing.files.too_big + tally.files.too_big > 0 && found.length === 0) return { kind: "failed", why: "too_big" };
        if (tally.files.damaged > 0 && found.length === 0) return { kind: "failed", why: "damaged" };
      } else {
        if (source.size > MAX_ENTRY_BYTES) return { kind: "failed", why: "too_big" };
        onProgress?.({ file, files: files.length, part: 1, parts: 1 });
        await tick();
        keep(take(decoder.decode(await source.read(0, source.size)), source.name, options));
      }
    }
  } catch (error) {
    if (error instanceof ZipProblem)
      return {
        kind: "failed",
        why: error.why === "entry_too_big" || error.why === "archive_too_big" ? "too_big" : error.why === "not_a_zip" ? "not_an_export" : "damaged",
      };
    return { kind: "failed", why: "unreadable" };
  }
  const packed = mergeBundles(bundles);
  // conversations of no known app, picked as an app that keeps its pack as files: they are that app's chats
  const asChats = packed !== undefined && as === packed.service ? found.splice(0) : [];
  const bundle: Bundle | undefined =
    packed === undefined || asChats.length === 0
      ? packed
      : {
          ...packed,
          parts: [...packed.parts, ...asChats.map((taken): Part => ({ kind: "chat", taken }))],
          left: { ...packed.left, lines: packed.left.lines + asChats.reduce((n, taken) => n + (lost.get(taken) ?? 0), 0) },
        };
  const takens = [...found, ...(bundle === undefined ? [] : bundleToTaken(bundle))];
  if (takens.length === 0) return { kind: "failed", why: "not_an_export" };
  // one service per import: the one with the most of what the person wrote, so a stray file of another doesn't change who it is from
  const by = new Map<Service, number>();
  for (const each of takens) by.set(each.service, (by.get(each.service) ?? 0) + each.messages + each.memory.length);
  const service = [...by.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? takens[0]?.service;
  if (service === undefined) return { kind: "failed", why: "not_an_export" };
  const chosen = takens.filter((each) => each.service === service);
  const history = historyOf(chosen, ORIGIN_OF_SERVICE[service], now);
  // a history is sent whole or not at all: one over what Sylo takes is said, never cut
  if (history.bytes > MAX_HISTORY_BYTES) return { kind: "failed", why: "too_long" };
  // the body with the other side's answers, made only where the export holds one; its answers of the oldest messages give way first to fit (./history)
  const hasAnswer = asked && chosen.some((each) => each.talks.some((talk) => talk.said.some((said) => said.answer !== undefined)));
  const withAnswers = hasAnswer ? historyOf(chosen, ORIGIN_OF_SERVICE[service], now, { answers: true }) : undefined;
  const answered = withAnswers !== undefined && (withAnswers.answers ?? 0) > 0 && withAnswers.bytes <= MAX_HISTORY_BYTES ? withAnswers : undefined;
  const dry = bundle !== undefined && bundle.service === service ? dryRun(bundle, history) : undefined;
  // a pack with nothing to send still shows what it holds, and says so; any other export with nothing of the person's is a failure
  if (history.messages === 0 && dry === undefined) return { kind: "failed", why: "nothing_of_yours" };
  return { kind: "ok", service, history, ...(answered === undefined ? {} : { answered }), files: files.length, ...(dry === undefined ? {} : { dry }) };
}

export function failureWords(why: ReadFailure): string {
  switch (why) {
    case "not_an_export":
      return t`That doesn’t look like an export from one of these apps. Choose the zip you downloaded, without opening it.`;
    case "nothing_of_yours":
      return t`There was nothing you wrote in it.`;
    case "too_big":
      return t`One file in that export is too big to open here. Try the Quick import instead.`;
    case "too_long":
      return t`That history is too long to import in one go. Try the Quick import instead.`;
    case "damaged":
      return t`That file looks damaged. Download the export again and choose the new one.`;
    case "unreadable":
      return t`Couldn’t open that file. Try choosing it again.`;
  }
}
