/**
 * The chat stress run (/chat?state=long-history-stress; the sample-data build only): one thread of 2,000 messages of every shape the chat draws
 * (prose, lists, tables, code, pictures, replies, reactions, long answers), all of it in the chat at once, then a scripted run of what makes a
 * chat lag: a reply streamed fast with a table and code arriving mid-stream, bursts of quick messages, and a fast reply while the person scrolls.
 * Each phase logs `PD <phase> start|end <ms>` (and the JS thread's stalls over it), so a device script can cut its frame and CPU numbers by
 * phase (apps/app/scripts/chat-stress). `?tps=250` sets the streaming speed in tokens a second. `?state=long-history-lump` runs the lump script (./lump.ts) and the fast reply, not the whole run. Before its first reply, typing in the composer is
 * counted the same way (scripts/chat-stress/typing.mjs): a keystroke draws the composer and no row of the thread.
 */
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { openCache, shelfNamed } from "@/core/cache/cache";
import type { CacheSealer } from "@/core/cache/sealed-cache";
import type { ChatStore } from "@/core/chat/store";
import { keepChat } from "@/core/chat/use-chat";
import { linkAutonomy } from "@/features/autonomy/live-link";
import { linkReceipts } from "@/features/chat/noted/live-link";
import { linkPageReceipts } from "@/features/chat/noted/page-receipts-link";
import { linkOnboarding } from "@/features/chat/onboarding/live";
import { linkKeeping } from "@/features/mepedia/keeping/live-link";
import { linkNotes } from "@/features/mepedia/noted/live-link";
import { linkPictures } from "@/features/mepedia/pictures";
import { linkStickers } from "@/features/stickers/live-link";
import { linkSoul } from "@/features/sylo/customize/soul/live";
import { linkJournal } from "@/features/sylo/journal/live-link";
import { linkTodos } from "@/features/things/live-todos-link";
import { linkVoice } from "@/features/voice/live";

import { useChat } from "../store";
import { runLump } from "./lump";
import { rng, stressReply, syloText, tokens, words } from "./stress-data";

export type { StressLine } from "./stress-data";
export { LUMP_SIZE, LUMP_STATE, STRESS_SIZE, STRESS_STATE, stressLines, stressReply, tokens } from "./stress-data";

type Say = (...frames: ServerFrame[]) => void;
type Append = (from: "person" | "sylo", text: string, id: string) => { seq: number; at: number };

/** What the stress run needs of the stand-in: how to speak as your Sylo, and how to write a line into the thread. */
export type StressHost = {
  say: Say;
  append: Append;
  frameOf: (line: { seq: number; at: number; from: "person" | "sylo"; text: string; id: string }) => ServerFrame;
};

/** A pass over every byte, as a seal makes (sample data, never a person's): it costs what sealing the kept chat costs, so the run pays for each write of it. */
function mask(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.length);
  let key = 0x5a;
  for (let i = 0; i < bytes.length; i++) {
    key = (key * 33 + 7) & 0xff;
    out[i] = (bytes[i] ?? 0) ^ key;
  }
  return out;
}

/** The sample data has no device keys: the stress chat's shelf is sealed by a stand-in that turns every byte, as a seal does. */
const sampleSealer: CacheSealer = { owner: "stress", seal: (_slot, plaintext) => mask(plaintext), open: (_slot, envelope) => mask(envelope) };

/**
 * Hangs on the chat everything a signed-in app hangs on it (session/SessionBridge.tsx): each listens to every change of the chat, a streamed
 * word included, so the stress run pays what the app pays. And the chat is kept on the device as the app keeps it.
 */
export function linkAsTheAppDoes(chat: ChatStore): void {
  const links = [
    linkNotes,
    linkKeeping,
    linkSoul,
    linkAutonomy,
    linkReceipts,
    linkPageReceipts,
    linkStickers,
    linkVoice,
    linkPictures,
    linkOnboarding,
    linkTodos,
    linkJournal,
  ];
  for (const link of links) {
    try {
      (link as (chat: ChatStore, ...rest: unknown[]) => unknown)(
        chat,
        () => undefined,
        () => "Stress",
      );
    } catch (error) {
      console.log(`PD link-failed ${link.name} ${String(error).slice(0, 80)}`);
    }
  }
  if (openCache(sampleSealer, shelfNamed("sylo-cache-stress"))) keepChat(chat);
}

let replies = 0;

/** Your Sylo streams `text` at `tps` tokens a second, one delta a token (a model's stream as the network brings it), then the whole message. */
export function streamFast(host: StressHost, text: string, tps: number): Promise<void> {
  const messageId = `stress-${++replies}`;
  const turn = `stress-turn-${replies}`;
  const parts = tokens(text);
  host.say({ type: "presence", state: "thinking", since: Date.now() });
  return new Promise((done) => {
    const started = Date.now();
    let sent = 0;
    const tick = () => {
      const due = Math.min(parts.length, Math.floor(((Date.now() - started) / 1000) * tps) + 1);
      for (; sent < due; sent++) host.say({ type: "delta", messageId, text: parts[sent], turn });
      if (sent < parts.length) {
        setTimeout(tick, 8);
        return;
      }
      const line = host.append("sylo", text, messageId);
      host.say({ ...(host.frameOf({ ...line, from: "sylo", text, id: messageId }) as Extract<ServerFrame, { type: "message" }>), turn } as ServerFrame, {
        type: "presence",
        state: "idle",
        since: Date.now(),
      });
      done();
    };
    tick();
  });
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The JS thread's stalls over a phase: a 16 ms timer's lateness, summed (how long the thread was busy past a frame) and the worst one. A device
 * script reads the lines; nothing else does.
 */
function stallMeter() {
  let last = Date.now();
  let late = 0;
  let worst = 0;
  let over50 = 0;
  let ticks = 0;
  const timer = setInterval(() => {
    const now = Date.now();
    const behind = Math.max(0, now - last - 16);
    late += behind;
    worst = Math.max(worst, behind);
    if (behind > 50) over50 += 1;
    ticks += 1;
    last = now;
  }, 16);
  return () => {
    clearInterval(timer);
    return { late, worst, over50, ticks };
  };
}

/** Counters a measuring build may add (time spent per part of the path, by name): read and cleared per phase, printed with it. */
const counters = () => (globalThis as { __syloPerf?: Record<string, number> }).__syloPerf;

async function phase(name: string, t0: number, run: () => Promise<void>) {
  console.log(`PD ${name} start ${Date.now() - t0}`);
  const before = { ...counters() };
  const meter = stallMeter();
  const rowsBefore = useChat.getState().items.length;
  await run();
  const { late, worst, over50, ticks } = meter();
  const now = counters() ?? {};
  const parts = Object.keys(now).map((key) => `${key} ${Math.round(now[key] - (before[key] ?? 0))}`);
  console.log(
    `PD ${name} end ${Date.now() - t0} late ${late} worst ${worst} over50 ${over50} ticks ${ticks} rows ${rowsBefore}->${useChat.getState().items.length}${parts.length ? ` ${parts.join(" ")}` : ""}`,
  );
}

/**
 * The scripted run, once the chat holds the thread: (b) a fast reply with a table and code mid-stream, (c) three bursts of quick messages,
 * (d) a fast reply the device script scrolls through (it starts swiping at `PD scroll-stream start`), and an idle spell before each.
 */
export async function runStress(host: StressHost, params: { tps?: string; script?: string }): Promise<void> {
  const tps = Math.max(20, Number(params.tps) || 250);
  const t0 = Date.now();
  while (useChat.getState().items.length < 100) await wait(250);
  console.log(`PD ready ${Date.now() - t0} rows ${useChat.getState().items.length} tps ${tps}`);
  await wait(6000);
  // the lump state: a reply after a stall (./lump.ts), then the fast stream, and no more
  if (params.script === "lump") {
    await runLump(host, (name, run) => phase(name, t0, run));
    await wait(2000);
    await phase("stream", t0, () => streamFast(host, stressReply(1), tps));
    console.log(`PD done ${Date.now() - t0}`);
    return;
  }
  await phase("idle", t0, () => wait(3000));
  await phase("stream", t0, () => streamFast(host, stressReply(1), tps));
  await wait(2500);
  await phase("bursts", t0, async () => {
    for (let burst = 0; burst < 3; burst++) {
      for (let i = 0; i < 8; i++) {
        const line = host.append("person", `quick ${burst}.${i} ${words(rng(burst * 10 + i), 6)}`, `stress-p-${burst}-${i}`);
        host.say(host.frameOf({ ...line, from: "person", text: `quick ${burst}.${i}`, id: `stress-p-${burst}-${i}` }));
        await wait(120);
      }
      for (let i = 0; i < 8; i++) {
        const text = syloText(rng(burst * 100 + i));
        const line = host.append("sylo", text, `stress-s-${burst}-${i}`);
        host.say(host.frameOf({ ...line, from: "sylo", text, id: `stress-s-${burst}-${i}` }));
        await wait(100);
      }
      await wait(1500);
    }
  });
  await wait(2500);
  await phase("scroll-stream", t0, () => streamFast(host, stressReply(2, 1.6), Math.round(tps * 1.2)));
  await wait(2500);
  await phase("scroll-idle", t0, () => wait(8000));
  console.log(`PD done ${Date.now() - t0}`);
}
