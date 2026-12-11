/**
 * Dev states for the attachments (`/chat?state=attach-<name>`, the sample-data build only): src/core's real chat store on a socket that never
 * touches the network, linked as a session links it, over a pretend Sylo that takes uploads the way the real one does (one part at a time, each
 * answered, the last with what it found), gives pictures and words back, and keeps the messages it is sent. Everything the person does goes
 * through the app's own code: the composer, the sheet's staging, the upload queue, the bubbles.
 *
 *   bubbles   the conversation as a reload brings it: a picture and words, three pictures, a PDF, a picture and a file, and what is gone
 *   chips     the same, and chips staged: Ready, Failed (Retry), uploading at 40%, and a PDF, a sheet and a note to open
 *   send      the same, and two pictures with words staged and sent as the composer's own Send does
 *   then      the same, and more words sent at once behind it while the pictures still go up: each waits its turn, and all go in the order written
 *   waiting   the same, with a file that never finishes going up: the picture's message and the words behind it stay on their way, the composer free
 *
 * The pretend Sylo goes by the file's name: `fail-<code>-…` is refused with that code, `slow-…` stops answering after its second part, anything
 * else is taken. `globalThis.__syloAttachDev` holds the frames the app sent. A real session always wins: with one, nothing here runs.
 */
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { ATTACH_PART_BYTES, type AttachmentRef, attachCodes } from "@sylo/protocol/client/attachments";
import { type ClientFrame, PROTOCOL_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";

import { File as FSFile, Paths } from "expo-file-system";
import { Platform } from "react-native";

import { MOCK } from "@/api";
import { ChatStore } from "@/core/chat/store";
import { PretendSylo } from "@/features/mepedia/noted/pretend";
import { useSession } from "@/session/session";
import { setDraft } from "../draft";
import { linkChat } from "../link";
import { useChat } from "../store";
import { samplePdf, samplePicture } from "./dev-samples";
import type { Picked } from "./staging";
import { staging } from "./state";

export const ATTACH_DEV_STATES = ["bubbles", "chips", "send", "then", "waiting"] as const;

let standing = false;

type Stored = { ref: AttachmentRef; bytes?: Uint8Array; words?: string };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A picture to look at: a soft gradient with its number. Real bytes, drawn in the page. */
async function drawPicture(label: string, w: number, h: number, hue: number, type: "image/webp" | "image/jpeg"): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext("2d");
  if (!g) throw new Error("no canvas");
  const gradient = g.createLinearGradient(0, 0, w, h);
  gradient.addColorStop(0, `hsl(${hue} 55% 38%)`);
  gradient.addColorStop(1, `hsl(${(hue + 70) % 360} 60% 62%)`);
  g.fillStyle = gradient;
  g.fillRect(0, 0, w, h);
  g.fillStyle = "rgba(255,255,255,.88)";
  g.font = `600 ${Math.round(Math.min(w, h) * 0.34)}px system-ui, sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(label, w / 2, h / 2);
  return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("no picture"))), type, 0.86));
}

async function bytesOf(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

/** A JPEG's size, from its frame header. */
function jpegSize(bytes: Uint8Array): { w: number; h: number } | undefined {
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) {
      at += 1;
      continue;
    }
    const marker = bytes[at + 1] ?? 0;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { h: ((bytes[at + 5] ?? 0) << 8) | (bytes[at + 6] ?? 0), w: ((bytes[at + 7] ?? 0) << 8) | (bytes[at + 8] ?? 0) };
    }
    at += 2 + (((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0));
  }
  return undefined;
}

export function standInAttach(state: string | undefined): void {
  if (!__DEV__ || !MOCK || standing || useSession.getState().chat !== undefined) return;
  const which = ATTACH_DEV_STATES.find((each) => each === state);
  if (which === undefined) return;
  standing = true;
  void begin(which);
}

async function begin(which: (typeof ATTACH_DEV_STATES)[number]): Promise<void> {
  const stored = new Map<string, Stored>();
  const sent: ClientFrame[] = [];
  const parts = new Map<string, { chunks: Uint8Array[]; got: number }>();
  const history: Extract<ServerFrame, { type: "message" }>[] = [];
  const now = Date.now();
  let seq = 0;
  const say = (from: "person" | "sylo", text: string, attachments?: AttachmentRef[], ago = 0): Extract<ServerFrame, { type: "message" }> => {
    seq += 1;
    const at = now - ago;
    return from === "person"
      ? { type: "message", seq, at, from, text, clientMessageId: `hist-${seq}`, ...(attachments === undefined ? {} : { attachments }) }
      : { type: "message", seq, at, from, text, messageId: `reply-${seq}` };
  };
  const keep = async (id: string, name: string, w: number, h: number, hue: number, label: string): Promise<AttachmentRef> => {
    const webp = typeof document === "undefined" ? samplePicture(hue) : await bytesOf(await drawPicture(label, w, h, hue, "image/webp"));
    const ref: AttachmentRef = { id, kind: "image", name, mime: "image/jpeg", size: webp.length, w, h };
    stored.set(id, { ref, bytes: webp });
    return ref;
  };
  const file = (id: string, name: string, mime: string, size: number, pages: number | undefined, words: string): AttachmentRef => {
    const ref: AttachmentRef = { id, kind: "file", name, mime, size, ...(pages === undefined ? {} : { pages }) };
    stored.set(id, { ref, words });
    return ref;
  };

  const lake = await keep("hist-lake", "Lake.jpg", 1200, 800, 205, "Lake");
  const [p1, p2, p3] = await Promise.all([
    keep("hist-p1", "Table 1.jpg", 900, 900, 20, "01"),
    keep("hist-p2", "Table 2.jpg", 900, 900, 150, "02"),
    keep("hist-p3", "Table 3.jpg", 900, 900, 290, "03"),
  ]);
  const budget = file(
    "hist-budget",
    "Budget 2026.pdf",
    "application/pdf",
    3_400_000,
    12,
    "Household budget 2026\n\nIncome\nSalary: 4,200 a month\n\nFixed costs\nRent: 1,350\nInsurance: 120\nTransport: 85\n\nSavings goal: 600 a month, held in the joint account.",
  );
  const plan = file(
    "hist-plan",
    "Saturday plan.docx",
    "application/octet-stream",
    48_000,
    2,
    "Saturday\n\nStew with bread, a cheese board, Guinness and one lighter beer.",
  );
  const garden = await keep("hist-garden", "Garden.jpg", 800, 1100, 110, "Garden");
  const gonePic: AttachmentRef = { id: "gone-pic", kind: "image", name: "Old receipt.jpg", mime: "image/jpeg", size: 90_000, w: 800, h: 600 };
  const goneFile: AttachmentRef = { id: "gone-file", kind: "file", name: "Old contract.pdf", mime: "application/pdf", size: 210_000, pages: 4 };
  history.push(
    say("person", "Which of these lakes would you pick for the weekend?", [lake], 50 * 60_000),
    say("sylo", "The one with the pier. It has a café nearby and parking is easy.", undefined, 49 * 60_000),
    say("person", "", [p1, p2, p3], 40 * 60_000),
    say("sylo", "The middle table is the quietest, so I would book that one.", undefined, 39 * 60_000),
    say("person", "Here is the budget I mentioned", [budget], 30 * 60_000),
    say("sylo", "Thanks. I have read it. Rent is the biggest line, then insurance.", undefined, 29 * 60_000),
    say("person", "", [garden, plan], 20 * 60_000),
    say("person", "And these two are old", [gonePic, goneFile], 10 * 60_000),
  );

  const sylo = new PretendSylo({ now: () => Date.now(), notes: [], minor: PROTOCOL_MINOR, after: 0 });
  sylo.latestSeq = seq;
  sylo.replay = (after) => [{ type: "presence", state: "idle", since: now }, ...history.filter((message) => message.seq > after)];

  const say2 = (...frames: ServerFrame[]) => sylo.say(...frames);
  const putAnswer = async (frame: Extract<ClientFrame, { type: "attach_put" }>) => {
    await sleep(frame.name.startsWith("slow-") ? 60 : 140);
    const held = parts.get(frame.attach) ?? { chunks: [], got: 0 };
    parts.set(frame.attach, held);
    const bytes = decodeBase64url(frame.data) ?? new Uint8Array(0);
    held.chunks[frame.part - 1] = bytes;
    held.got = frame.part;
    const refused = /^fail-([a-z_]+)-/.exec(frame.name)?.[1];
    if (refused !== undefined && frame.part === 1) {
      const code = attachCodes.find((each) => each === refused) ?? "refused";
      say2({ type: "attach_result", opId: frame.opId, attach: frame.attach, outcome: "refused", code });
      return;
    }
    if (frame.name.startsWith("slow-") && frame.part > 2) return;
    if (frame.part < frame.parts) {
      say2({ type: "attach_result", opId: frame.opId, attach: frame.attach, outcome: "part", received: frame.part });
      return;
    }
    const whole = new Uint8Array(frame.total);
    let at = 0;
    for (const chunk of held.chunks) {
      whole.set(chunk, at);
      at += chunk.length;
    }
    const image = frame.mime.startsWith("image/");
    const size = image ? jpegSize(whole) : undefined;
    const ref: AttachmentRef = {
      id: frame.attach,
      kind: image ? "image" : "file",
      name: frame.name,
      mime: frame.mime,
      size: frame.total,
      ...(size === undefined ? {} : { w: size.w, h: size.h }),
      ...(image ? {} : { pages: 3 }),
    };
    stored.set(frame.attach, {
      ref,
      ...(image ? { bytes: whole } : { words: `Words read from ${frame.name}.\n\nThis is what your Sylo read out of the file you sent.` }),
    });
    say2({
      type: "attach_result",
      opId: frame.opId,
      attach: frame.attach,
      outcome: "done",
      kind: ref.kind,
      mime: frame.mime,
      size: frame.total,
      ...(size === undefined ? {} : { w: size.w, h: size.h }),
      ...(image ? {} : { pages: 3 }),
    });
  };

  sylo.heard = (_socket, frame) => {
    sent.push(frame);
    if (frame.type === "attach_put") void putAnswer(frame);
    else if (frame.type === "attach_get") {
      void sleep(120).then(() => {
        for (const id of frame.ids) {
          const held = stored.get(id);
          if (held === undefined || id.startsWith("gone")) say2({ type: "attach_body", id, view: frame.view, gone: true });
          else if (frame.view === "text")
            say2(
              held.words === undefined
                ? { type: "attach_body", id, view: "text", unavailable: true }
                : { type: "attach_body", id, view: "text", text: held.words },
            );
          else if (held.bytes === undefined) say2({ type: "attach_body", id, view: frame.view, unavailable: true });
          else say2({ type: "attach_body", id, view: frame.view, mime: "image/webp", data: encodeBase64url(held.bytes) });
        }
      });
    } else if (frame.type === "send") {
      const refs = (frame.attachments ?? []).flatMap((id) => (stored.get(id) === undefined ? [] : [(stored.get(id) as Stored).ref]));
      seq += 1;
      const at = Date.now();
      const message: Extract<ServerFrame, { type: "message" }> = {
        type: "message",
        seq,
        at,
        from: "person",
        text: frame.text,
        clientMessageId: frame.clientMessageId,
        ...(refs.length === 0 ? {} : { attachments: refs }),
      };
      history.push(message);
      sylo.latestSeq = seq;
      say2({ type: "ack", clientMessageId: frame.clientMessageId, seq, at }, message);
      void sleep(900).then(() => {
        const reply = say("sylo", refs.length > 0 ? "Got it. I can see what you sent." : "Got it.");
        history.push(reply);
        sylo.latestSeq = seq;
        say2(reply);
      });
    }
  };

  let opens = 0;
  const chat = new ChatStore({
    url: "wss://stand-in.invalid/connect",
    token: () => Promise.resolve("stand-in"),
    socket: () => {
      const socket = sylo.socket();
      setTimeout(() => socket.open(), opens++ === 0 ? 30 : 300);
      return socket;
    },
  });
  (globalThis as { __syloAttachDev?: unknown }).__syloAttachDev = { sent: () => sent, staging, chat };
  linkChat(chat, "stand-in");
  chat.start();
  if (which === "bubbles") return;

  await sleep(900);
  const pick = async (name: string, kind: "image" | "file", mime: string, size: number, hue = 200): Promise<Picked> => {
    if (kind === "file") {
      const words = name.endsWith(".csv")
        ? "Month,Rent,Insurance,Savings\nJanuary,1350,120,600\nFebruary,1350,120,600\nMarch,1350,125,650\n"
        : name.endsWith(".md")
          ? "# Saturday plan\n\nStew with bread, a cheese board and **Guinness**.\n\n- shop on Friday\n- bake the bread at four\n"
          : undefined;
      const bytes =
        words === undefined
          ? mime === "application/pdf"
            ? samplePdf(name.replace(/\.pdf$/, ""), size)
            : new Uint8Array(size).fill(65)
          : new TextEncoder().encode(words);
      if (Platform.OS !== "web") {
        // a phone has no Blob-backed picker source: the bytes are a file in the cache, as the system's file chooser would hand over
        const made = new FSFile(Paths.cache, `attach-dev-${name}`);
        made.create({ overwrite: true });
        made.write(new Uint8Array(bytes));
        return { name, mime, size: bytes.length, kind, source: made.uri };
      }
      const blob = new File([new Uint8Array(bytes)], name, { type: mime });
      return { name, mime, size: blob.size, kind, source: blob };
    }
    if (Platform.OS !== "web") {
      // a phone has no canvas: a picture the sample-data build's setup put in the library (the proof's photo push), read where it lies
      const uri = `file:///sdcard/Pictures/SyloAttach/${["lake", "garden", "market", "pier", "stew", "trail"][hue % 6]}.jpg`;
      return { name, mime: "image/jpeg", size: 0, kind, source: uri, preview: uri, w: 1600, h: 1200 };
    }
    const blob = new File([await drawPicture(name.slice(0, 2), 1600, 1200, hue, "image/jpeg")], name, { type: "image/jpeg" });
    return { name, mime: "image/jpeg", size: blob.size, kind, source: blob, preview: URL.createObjectURL(blob), w: 1600, h: 1200 };
  };
  if (which === "chips") {
    // Ready, Failed (busy: Retry offers itself), uploading at 40% (five parts, stopped after two), Queued behind it
    staging.add([
      await pick("Ready.jpg", "image", "image/jpeg", 1, 160),
      await pick("fail-busy-Taxes.pdf", "file", "application/pdf", 90_000),
      await pick("slow-Lease.pdf", "file", "application/pdf", ATTACH_PART_BYTES * 5 - 100),
      await pick("Lease summary.pdf", "file", "application/pdf", 4200),
      await pick("Budget.csv", "file", "text/csv", 1),
      await pick("Saturday plan.md", "file", "text/markdown", 1),
    ]);
    return;
  }
  staging.add([
    await pick("Table A.jpg", "image", "image/jpeg", 1, 40),
    await pick("Table B.jpg", "image", "image/jpeg", 1, 260),
    ...(which === "waiting" ? [await pick("slow-Menu.pdf", "file", "application/pdf", ATTACH_PART_BYTES * 5 - 100)] : []),
  ]);
  setDraft("Which one do you like?");
  await sleep(300);
  useChat.getState().send();
  if (which === "send") return;
  // the next words go at once, while the pictures are still on their way
  setDraft("The one by the window would be nice.");
  useChat.getState().send();
}
