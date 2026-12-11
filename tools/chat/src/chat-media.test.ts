// sylo-chat sending files and voice notes and answering approval cards, end to end against a fake Sylo on a local port: the frames the app
// sends, in its order, and the dev device's approval checked by the crypto core as your Sylo checks it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { ATTACH_MINOR, ATTACH_PART_BYTES } from "@sylo/protocol/client/attachments";
import type { AttachPutFrame, SendFrame } from "@sylo/protocol/client/frames";
import { ChatSession } from "@sylo/protocol/client/session";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DevApprover } from "./approver.ts";
import { CardAnswer } from "./card-answer.ts";
import { type ChatIo, runChat } from "./chat.ts";
import { Connection } from "./connection.ts";
import { SigningDevice } from "./device.ts";
import { FakeSylo } from "./fake-sylo.ts";
import { parseChatArgs } from "./options.ts";
import { ScriptWork } from "./script-work.ts";

const TOKEN = "t".repeat(43);

let fake: FakeSylo;
let home: string;

beforeEach(async () => {
  fake = await FakeSylo.start([TOKEN]);
  fake.minor = ATTACH_MINOR;
  home = mkdtempSync(join(tmpdir(), "sylo-chat-media-"));
  mkdirSync(join(home, ".sylo"));
  writeFileSync(join(home, ".sylo", "dev-tokens-local.json"), JSON.stringify({ [TOKEN]: "dev-test" }));
});

afterEach(async () => {
  await fake.stop();
  rmSync(home, { recursive: true, force: true });
});

function file(name: string, bytes: Uint8Array | string): string {
  const path = join(home, name);
  writeFileSync(path, bytes);
  return path;
}

/** `length` bytes that differ from part to part, so a part sent twice or out of order shows. */
function counting(length: number): Uint8Array {
  return Uint8Array.from({ length }, (_, at) => (at * 7 + Math.floor(at / ATTACH_PART_BYTES)) % 251);
}

/** A RIFF WAVE file of `ms` of silence, 16-bit mono at 16 kHz. */
function wav(ms: number): Uint8Array {
  const data = 32 * ms;
  const bytes = new Uint8Array(44 + data);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("RIFF"), 0);
  view.setUint32(4, 36 + data, true);
  bytes.set(new TextEncoder().encode("WAVEfmt "), 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  bytes.set(new TextEncoder().encode("data"), 36);
  view.setUint32(40, data, true);
  return bytes;
}

/** One run of sylo-chat, with what it prints collected. */
class Run {
  output = "";
  readonly done: Promise<number>;

  constructor(argv: readonly string[]) {
    const command = parseChatArgs(["--url", fake.url, "--user", "dev-test", "--timeout", "8", ...argv]);
    if (command.kind !== "chat") {
      throw new Error("expected options");
    }
    const output = new Writable({
      write: (chunk: Buffer, _encoding, callback) => {
        this.output += chunk.toString("utf8");
        callback();
      },
    });
    const io: ChatIo = { home, environ: {}, input: new PassThrough(), output };
    this.done = runChat(command.options, io);
  }
}

async function chat(argv: readonly string[]): Promise<{ code: number; output: string }> {
  const run = new Run(argv);
  const code = await run.done;
  return { code, output: run.output };
}

describe("sending files", () => {
  it("brings each file in a part at a time, then sends the message naming them, and waits for the reply", async () => {
    const pdf = counting(2 * ATTACH_PART_BYTES + 1000);
    const run = new Run(["--send", "What's the total?", "--attach", file("invoice.pdf", pdf), "--attach", file("receipt.jpg", "jpeg"), "--wait-reply"]);
    await vi.waitFor(() => expect(fake.transcript.some((message) => message.from === "person")).toBe(true));
    fake.commit("reply-1", "The invoice comes to 482.50.");
    expect(await run.done).toBe(0);
    const puts = fake.framesOf("attach_put") as AttachPutFrame[];
    expect(puts.map(({ part, parts, total, name, mime }) => ({ part, parts, total, name, mime }))).toEqual([
      { part: 1, parts: 3, total: pdf.length, name: "invoice.pdf", mime: "application/pdf" },
      { part: 2, parts: 3, total: pdf.length, name: "invoice.pdf", mime: "application/pdf" },
      { part: 3, parts: 3, total: pdf.length, name: "invoice.pdf", mime: "application/pdf" },
      { part: 1, parts: 1, total: 4, name: "receipt.jpg", mime: "image/jpeg" },
    ]);
    const [send] = fake.framesOf("send") as SendFrame[];
    expect(send).toMatchObject({ text: "What's the total?", attachments: [puts[0]?.attach, puts[3]?.attach] });
    expect(fake.attachments.get(puts[0]?.attach ?? "")?.bytes).toEqual(pdf);
    expect(run.output).toContain("· invoice.pdf kept as a file (application/pdf)");
    expect(run.output).toContain("· receipt.jpg kept as a picture, 640x480");
    expect(run.output).toContain("The invoice comes to 482.50.");
  });

  it("sends files alone, with no words, and brings one in again when your Sylo was busy", async () => {
    fake.attachRefusals.push("busy");
    const { code } = await chat(["--attach", file("bank.csv", "Date,Amount\n2026-10-04,-31.37\n")]);
    expect(code).toBe(0);
    expect(fake.framesOf("attach_put")).toHaveLength(2);
    expect(fake.framesOf("send")).toEqual([expect.objectContaining({ text: "", attachments: [expect.any(String)] })]);
  });

  it("sends no message when your Sylo refuses a file, and says why", async () => {
    fake.attachRefusals.push("not_allowed_type");
    const { code, output } = await chat(["--send", "here", "--attach", file("tool.exe", "MZ")]);
    expect(code).toBe(1);
    expect(output).toContain("! your Sylo didn't take tool.exe (not_allowed_type)");
    expect(fake.framesOf("send")).toEqual([]);
  });

  it("says so, and sends nothing, to a Sylo older than attachments", async () => {
    fake.minor = ATTACH_MINOR - 1;
    const { code, output } = await chat(["--attach", file("bank.csv", "a,b")]);
    expect(code).toBe(1);
    expect(output).toContain("! this Sylo doesn't take pictures and files yet");
    expect(fake.framesOf("attach_put")).toEqual([]);
  });
});

describe("sending a voice note", () => {
  it("sends the file as a take, which becomes the person's message, and waits for the reply", async () => {
    const audio = wav(2500);
    const run = new Run(["--voice", file("note.wav", audio), "--wait-reply"]);
    await vi.waitFor(() => expect(fake.voices.size).toBe(1));
    fake.commit("reply-1", "Pepper, for a grey kitten.");
    expect(await run.done).toBe(0);
    expect([...fake.voices.values()]).toEqual([{ format: "wav", ms: 2500, bytes: audio }]);
    expect(fake.framesOf("voice")).toEqual([expect.objectContaining({ part: 1, parts: 2, format: "wav", ms: 2500 }), expect.objectContaining({ part: 2 })]);
    expect(run.output).toContain("you: the words of a voice note");
    expect(run.output).toContain("Pepper, for a grey kitten.");
  });

  it("fails, saying why, when your Sylo hears nothing in it", async () => {
    fake.voiceRefusal = "nothing_heard";
    const { code, output } = await chat(["--voice", file("note.wav", wav(800))]);
    expect(code).toBe(1);
    expect(output).toContain("! your Sylo didn't take the voice note (nothing_heard)");
  });
});

describe("answering an approval card from the command line", () => {
  it("declines the oldest open card, or the one --card names, and waits until it is declined", async () => {
    fake.openApproval("card-1", encodeBase64url(new Uint8Array([1, 2, 3])));
    fake.openApproval("card-2", encodeBase64url(new Uint8Array([4, 5, 6])));
    expect((await chat(["--decline"])).code).toBe(0);
    expect(fake.framesOf("decline")).toEqual([{ type: "decline", cardId: "card-1" }]);
    fake.openApproval("card-3", encodeBase64url(new Uint8Array([7, 8, 9])));
    const { code, output } = await chat(["--decline", "--card", "card-3"]);
    expect(code).toBe(0);
    expect(output).toContain("· declining card card-3");
    expect([...fake.approvals.values()].map((card) => [card.cardId, card.state])).toEqual([
      ["card-1", "declined"],
      ["card-2", "open"],
      ["card-3", "declined"],
    ]);
  });

  it("refuses to approve with a dev token, whose Sylo has no device to sign with", async () => {
    await expect(new Run(["--approve"]).done).rejects.toThrow("--approve needs a dev user signed in at a backend");
  });
});

describe("picking on a choice card from the command line", () => {
  const options = [
    { id: "o-1", label: "Worten" },
    { id: "o-2", label: "Fnac" },
    { id: "o-3", label: "MediaMarkt" },
  ];

  it("picks the options at their places on the oldest open card, or the one --card names, and waits until the card has the answer", async () => {
    fake.showCard({ type: "card", cardId: "card-1", kind: "choice", state: "open", title: "Which shop?", options, multiple: false });
    fake.showCard({ type: "card", cardId: "card-2", kind: "choice", state: "open", title: "Which shops?", options, multiple: true });
    const first = await chat(["--pick", "2"]);
    expect(first.code).toBe(0);
    expect(first.output).toContain('· picking "Fnac" on card card-1');
    expect(await chat(["--pick", "1", "--pick", "3", "--card", "card-2"])).toMatchObject({ code: 0 });
    expect(fake.transcript.filter((message) => message.from === "person").map((message) => [message.text, message.cardId])).toEqual([
      ["Fnac", "card-1"],
      ["Worten, MediaMarkt", "card-2"],
    ]);
    expect([...fake.cards.values()].map((card) => [card.cardId, card.state, card.chosen])).toEqual([
      ["card-1", "answered", ["o-2"]],
      ["card-2", "answered", ["o-1", "o-3"]],
    ]);
  });

  it("fails, saying why, at a place the card hasn't, or with several options on a card that takes one", async () => {
    fake.showCard({ type: "card", cardId: "card-1", kind: "choice", state: "open", title: "Which shop?", options, multiple: false });
    const beyond = await chat(["--pick", "4"]);
    expect(beyond.code).toBe(1);
    expect(beyond.output).toContain("! card card-1 has 3 options: none at place 4");
    const several = await chat(["--pick", "1", "--pick", "2"]);
    expect(several.code).toBe(1);
    expect(several.output).toContain("! card card-1 takes one option");
    expect(fake.framesOf("card_answer")).toEqual([]);
  });
});

const AT = Date.UTC(2026, 9, 1, 12, 0, 0);

/** A dev device whose account starts with it, a test send's action object of that account, and your Sylo's check of an approval of it. */
async function approvalSetup(since: () => number = () => AT) {
  const module = await loadModule();
  const crypto = SyloCrypto.instantiate(module, { environment: "local" });
  const device = crypto.createDevDevice();
  const genesis = device.genesis({ at: AT, epochs: ["conversation", "core"].map((scope) => ({ scope, epoch: 1, from: AT })) });
  const opened = genesis.ok ? crypto.openChain({ heads: [genesis.head], pinned: null }) : undefined;
  if (!genesis.ok || opened === undefined || !opened.ok) {
    throw new Error("no account");
  }
  const signing = new SigningDevice({ crypto, device, chain: opened.chain });
  const members = {
    kind: "send",
    account: signing.account,
    run: "run-1",
    idem: new Uint8Array(16).fill(3),
    connection: "test",
    to: ["ana@example.com"],
    text: "Lunch at 1?",
  };
  const action = crypto.encodeObject("action", members);
  const sylo = SyloCrypto.instantiate(module, { environment: "staging" }).openChain({ heads: [genesis.head], pinned: { account: opened.account } });
  if (!action.ok || !sylo.ok) {
    throw new Error("no action");
  }
  fake.checkApproval = (frame) => {
    const approval = decodeBase64url(frame.approval) ?? new Uint8Array();
    const verified = sylo.chain.verifyApproval({
      approval,
      action: action.bytes,
      kind: "send",
      connection: "test",
      run: "run-1",
      now: Date.now(),
      used: 0,
      since: since(),
    });
    return verified.ok ? undefined : verified.code;
  };
  return { approver: new DevApprover(signing), action: encodeBase64url(action.bytes) };
}

/** Answers the oldest open card as `--approve` does, on a connection of its own, until it is done or can't be. */
async function approve(approver: DevApprover, shouldWaitForReply = false): Promise<{ problem: string | undefined; lines: string[] }> {
  const session = new ChatSession({ afterSeq: 0, newId: () => crypto.randomUUID() });
  const lines: string[] = [];
  let connection: Connection | undefined;
  const mode = { kind: "answer", choice: "approve", cardId: undefined, shouldWaitForReply } as const;
  const work = new ScriptWork({
    session,
    mode,
    files: [],
    take: undefined,
    approver,
    apply: (step) => connection?.apply(step),
    say: (said) => lines.push(...said),
  });
  const problem = await new Promise<string | undefined>((resolve) => {
    connection = new Connection({
      url: fake.url,
      token: TOKEN,
      session,
      onStatus: () => undefined,
      onStep: (step) => {
        work.heard(step);
        if (work.problem !== undefined || work.isDone) {
          resolve(work.problem);
        }
      },
    });
    connection.start();
  });
  work.stop();
  connection?.stop();
  return { problem, lines };
}

describe("approving with the dev user's own dev device", () => {
  it("signs an approval of the card's action that your Sylo's check takes, and waits until the action is carried out", async () => {
    const { approver, action } = await approvalSetup();
    fake.openApproval("card-1", action, Date.now() + 3_600_000);
    const { problem, lines } = await approve(approver);
    expect(problem).toBeUndefined();
    expect(fake.approvals.get("card-1")).toMatchObject({ state: "approved", outcome: "done" });
    expect(lines).toEqual([
      "· card card-1 asks to send a message, a test: nothing is sent",
      "    to: ana@example.com",
      "    Lunch at 1?",
      "· approving card card-1 with this terminal's dev device",
    ]);
  });

  it("waits for your Sylo's reply after the card, when asked", async () => {
    const { approver, action } = await approvalSetup();
    fake.openApproval("card-1", action, Date.now() + 3_600_000);
    fake.replyAfterCard = "Done: it went through (a test, so nothing was sent).";
    expect((await approve(approver, true)).problem).toBeUndefined();
    expect(fake.transcript.at(-1)?.text).toBe("Done: it went through (a test, so nothing was sent).");
  });

  it("signs again when your Sylo's storage is newer than the approval, and stops on any other refusal", async () => {
    let since = Date.now();
    const { approver, action } = await approvalSetup(() => since);
    fake.openApproval("card-1", action, Date.now() + 3_600_000);
    const session = new ChatSession({ afterSeq: 0, newId: () => crypto.randomUUID() });
    let connection: Connection | undefined;
    const said: string[] = [];
    const apply = (step: Parameters<Connection["apply"]>[0]): void => connection?.apply(step);
    const say = (lines: readonly string[]): number => said.push(...lines);
    const work = new CardAnswer({ session, apply, approver, choice: "approve", cardId: undefined, shouldWaitForReply: false, say, resignMs: 50 });
    await new Promise<void>((resolve) => {
      connection = new Connection({
        url: fake.url,
        token: TOKEN,
        session,
        onStatus: () => undefined,
        onStep: (step) => {
          work.heard(step);
          if (step.events.some((event) => event.kind === "approval_refused")) {
            // The storage's two minutes have passed by the time it signs again.
            since = Date.now() - 300_000;
          }
          if (work.isDone) {
            resolve();
          }
        },
      });
      connection.start();
    });
    work.stop();
    connection?.stop();
    const approvals = fake.framesOf("approve");
    expect(approvals).toHaveLength(2);
    expect(approvals[0]).not.toEqual(approvals[1]);
    expect(said).toContain("· your Sylo's storage is new: signing card card-1 again in 0 s");
    expect(fake.approvals.get("card-1")).toMatchObject({ state: "approved", outcome: "done" });
  });

  it("fails, saying why, when your Sylo refuses the approval for another reason", async () => {
    const { approver, action } = await approvalSetup();
    fake.openApproval("card-1", action, Date.now() + 3_600_000);
    fake.checkApproval = () => "bad_signature";
    expect((await approve(approver)).problem).toBe("your Sylo refused the approval of card card-1 (bad_signature)");
    expect(fake.approvals.get("card-1")?.state).toBe("open");
  });
});
