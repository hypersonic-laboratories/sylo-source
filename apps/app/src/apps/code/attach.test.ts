// Pictures and files with Remote's words (capability remote_attach): where the "+" is offered, that a send never goes to the chat, and how a bubble and a refusal read.

import { ATTACH_LIMITS, type AttachmentRef } from "@sylo/protocol/client/attachments";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { attachWhy, offersAttach, offersAttachToNew, REMOTE_ATTACH_MAX, remoteAttachMax } from "./attach";
import { sendFailureText } from "./data/outbox";
import { createStamps, itemsOf } from "./items";
import { attachmentsWords, foldLines, refusalWords, type Session } from "./model";
import { DELIVERED, NOT_SENT, SENDING, TO } from "./row-fixtures";
import { isKeptWords } from "./words";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (path: string) => fs.readFileSync(filePathOf(new URL(path, import.meta.url)), "utf8");
const composer = read("../../features/chat/Composer.tsx");
const portSend = read("../../features/chat/port-send.ts");
const thread = read("./CodeComposer.tsx");
const fresh = read("./NewThread.tsx");

const run: Pick<Session, "run" | "harness"> = { run: "r0123456789abcdef", harness: "claude" };
const own: Pick<Session, "run" | "harness"> = { run: undefined, harness: "claude" };
const live = (takes: boolean | undefined, takesSession?: boolean) => ({
  kind: "live" as const,
  ...(takes === undefined ? {} : { takesAttachments: () => takes }),
  ...(takesSession === undefined ? {} : { takesSessionAttachments: () => takesSession }),
});

describe("where a thread offers pictures and files", () => {
  it("offers them for a run of Claude Code on a live source whose connection speaks remote_attach, and on the scripted host", () => {
    expect(offersAttach(run, live(true), false)).toBe(true);
    expect(offersAttach(run, { kind: "sample", takesAttachments: () => true }, false)).toBe(true);
    expect(offersAttach(run, { kind: "sample" }, false)).toBe(true);
  });

  it("offers them for a session of the person's own where the connection speaks remote_session_attach, and for the first words of a new session on the same terms", () => {
    expect(offersAttach(own, live(undefined, true), false)).toBe(true);
    expect(offersAttach(own, { kind: "sample" }, false)).toBe(true);
    expect(offersAttachToNew("claude", live(undefined, true))).toBe(true);
    expect(offersAttachToNew("claude", { kind: "sample" })).toBe(true);
  });

  it("follows the capability for each kind of thread: a run needs remote_attach, a session or a new one remote_session_attach", () => {
    expect(offersAttach(run, live(true, false), false)).toBe(true);
    expect(offersAttach(run, live(false, true), false)).toBe(false);
    expect(offersAttach(own, live(true, false), false)).toBe(false);
    expect(offersAttach(own, live(true), false)).toBe(false);
    expect(offersAttachToNew("claude", live(true, false))).toBe(false);
  });

  it("never offers a way that cannot work: an old Sylo, Codex, a thread that takes no words, nothing open", () => {
    expect(offersAttach(own, live(true), false)).toBe(false);
    expect(offersAttach({ ...own, harness: "codex" }, live(true, true), false)).toBe(false);
    expect(offersAttach(own, live(true, true), true)).toBe(false);
    expect(offersAttachToNew("codex", live(true, true))).toBe(false);
    expect(offersAttachToNew("claude", live(true))).toBe(false);
    expect(offersAttachToNew("claude", undefined)).toBe(false);
    expect(offersAttach(run, live(false), false)).toBe(false);
    expect(offersAttach(run, live(undefined), false)).toBe(false);
    expect(offersAttach({ ...run, harness: "codex" }, live(true), false)).toBe(false);
    expect(offersAttach(run, live(true), true)).toBe(false);
    expect(offersAttach(undefined, live(true), false)).toBe(false);
    expect(offersAttach(run, undefined, false)).toBe(false);
  });

  it("holds the most the wire carries: the chat's eight, and four over a connection that did not say attach_eight", () => {
    expect(REMOTE_ATTACH_MAX).toBe(8);
    expect(REMOTE_ATTACH_MAX).toBe(ATTACH_LIMITS.perMessage);
    expect(remoteAttachMax({ minor: CAPS_MINOR, caps: new Set(["attach_eight", "remote_attach"]) })).toBe(8);
    expect(remoteAttachMax({ minor: CAPS_MINOR, caps: new Set(["remote_attach"]) })).toBe(4);
    expect(remoteAttachMax(CAPS_MINOR)).toBe(4);
  });
});

describe("the composer's \"+\" in Remote (the chat's own composer, given a port)", () => {
  it('shows the "+", the chips and the paste only for a port that says attach, and never for a port without it', () => {
    expect(composer).toMatch(/const attaches = port\?\.attach === true;/);
    // the "+" is never left out of a thread that says why it is off (`attachOff`); a port's own "+" (`lead`, Code on a wide window) stands there instead when given
    expect(composer).toMatch(/const plus = plusDrawn\(port\);/);
    expect(composer).toMatch(
      /\{plus \? \(\s*<View style=\{\{ marginBottom: lift \}\}>\s*\{port\?\.lead \? \(\s*port\.lead\(route\)\s*\) : \(\s*<AddAttachment/,
    );
    // a port that takes none now and holds no chips draws the strip for its one line, where a press on its dimmed "+" says why
    expect(composer).toMatch(/\{port && !attaches && \(heldBack \|\| port\.attachOff === undefined\) \? null : <StagedChips \/>\}/);
    expect(composer).toMatch(/useDropIn\(port && !attaches \? noFrame : capsuleRef, attaches \? REMOTE_THREAD_ROUTE : undefined, route\)/);
    // the "+" asks the port's route, never the chat link alone; the real Remote source has no put, so its chips go up the chat's connection as before
    // the staging's route and limit are held only while this composer's screen is shown, and let go of by identity (./attachments/state.ts `holdAttachments`)
    expect(composer).toMatch(/useEffect\(\(\) => holdAttachments\(route, attachMax, screenFocused\), \[route, attachMax, screenFocused\]\)/);
    expect(composer).toMatch(/<AddAttachment frame=\{capsuleRef\} own=\{route\}/);
    expect(composer).toMatch(/\(attaches \? \(attachPut === undefined \? \{\} : \{ put: attachPut \}\) : undefined\)/);
    // the old rule, which hid them from every port, is gone
    expect(composer).not.toMatch(/\{port \? null : \(\s*<View style=\{\{ marginBottom: lift \}\}>\s*<AddAttachment/);
    expect(composer).not.toMatch(/\{port \? null : \(\s*<StagedChips/);
  });

  it("still needs words to send in Remote but in a thread that says attachAlone, and waits for the pictures a send holds", () => {
    // never gated on an upload: no `waiting` term, the message is the thread's outbox's at the tap
    expect(composer).toMatch(/const sendable = port \? portSendable\(port, hasText, attaches, staged\) : canSend\(staged, hasText\);/);
    expect(portSend).not.toMatch(/waiting/);
    // the send itself leaves with no words only where the port says attachAlone and a picture is staged
    expect(portSend).toMatch(
      /if \(!portHasSomething\(o\.port, typed !== "", plan === "with_chips" \? carried\(o\.staging\.getSnapshot\(\)\)\.length : 0\)\) return;/,
    );
    // a reply's quote goes with words only, as in the main chat
    expect(portSend).toMatch(/const about = typed === "" \? null : o\.reference\.get\(\);/);
  });

  it("says attachAlone for a session thread from the source, and never for the new-session screen: its first words need words", () => {
    expect(thread).toMatch(/\.\.\.\(source\?\.takesAttachmentsAlone\?\.\(\) === true \? \{ attachAlone: true \} : \{\}\)/);
    expect(fresh).not.toMatch(/attachAlone/);
  });

  it("tells a refused first start in the thread's own foot, in plain words: the new-session screen holds no refusal of its own", () => {
    expect(fresh).toMatch(/sendTo\(/);
    expect(fresh).not.toMatch(/refusalWords|notFoundDetail/);
    const outbox = read("./data/outbox.ts");
    expect(outbox).toMatch(/export function sendFailureText\(/);
    expect(sendFailureText("host_old", "Studio")).toBe("Update Sylo on Studio to start a session from here.");
    expect(sendFailureText("not_found", "Studio")).not.toMatch(/\b(agent|assistant|bot)\b/i);
  });

  it("hands the ready chips to the thread's port and never to the chat: the staging's send is given where to deliver", () => {
    expect(portSend).toMatch(/const uploading = o\.staging\.detach\(\);\s*o\.port\.send\(text, typed, uploading\?\.refs\(\) \?\? \[\], uploading\);/);
    expect(portSend).not.toMatch(/staging\.submit/);
    // the chat's own send is the other branch of the same ternary, never called from the port's
    const portBranch = composer.slice(composer.indexOf("const send = port"), composer.indexOf("const stop = port"));
    expect(portBranch).toMatch(/sendOverPort\(/);
    expect(portBranch).not.toMatch(/chatSend\(/);
    expect(portBranch).not.toMatch(/sendAttachedLive|\.sendAttached\(/);
    expect(portSend).not.toMatch(/chatSend|sendAttachedLive|\.sendAttached\(/);
  });

  it("is offered by a session thread and by the new-session screen through the one rule above, to the very same composer", () => {
    expect(thread).toMatch(/const attach = offersAttach\(session, source, closed\);/);
    expect(thread).toMatch(
      /\.\.\.\(attach\s*\? \{\s*attach: true,\s*attachMax,\s*\.\.\.\(source\?\.putAttachment \? \{ attachPut: source\.putAttachment \} : \{\}\)/,
    );
    expect(fresh).toMatch(/offersAttachToNew\(harness\.id, source\)/);
    expect(fresh).toMatch(
      /\.\.\.\(attach\s*\? \{ attach: true, attachMax: attachLimit, \.\.\.\(source\?\.putAttachment \? \{ attachPut: source\.putAttachment \} : \{\}\) \}\s*: \{ attachOff: t`[^`]+` \}\)/,
    );
    expect(fresh).toMatch(/<Composer[\s\S]*port=\{port\}/);
  });

  it("sends from the session the words were written in", () => {
    expect(thread).toMatch(/await send\(words, attachments, sessionKey\)/);
  });
});

describe("the bubble of words with pictures", () => {
  const picture: AttachmentRef = { id: "a".repeat(22), kind: "image", name: "shot.webp", mime: "image/webp", size: 900, w: 640, h: 480 };

  it("draws the pictures a send carried on the chat's own user bubble, and none on a plain one", () => {
    const rows = foldLines([], {
      harness: "claude",
      working: false,
      sent: [
        { id: "1", text: "what is this", after: 0, to: TO, state: DELIVERED, attachments: [picture] },
        { id: "2", text: "and this", after: 0, to: TO, state: NOT_SENT },
      ],
    });
    const [first, second] = itemsOf(rows, { state: "waiting", stamps: createStamps(() => 1, 0, 1) });
    expect(first).toMatchObject({ kind: "user", text: "what is this", attachments: [picture] });
    expect(second).toMatchObject({ kind: "user", text: "and this", delivery: "not_sent" });
    expect(second && "attachments" in second).toBe(false);
  });

  it("draws a send of pictures with no words as the chat's picture-only bubble: the pictures, no words, the same user item", () => {
    const rows = foldLines([], { harness: "claude", working: false, sent: [{ id: "1", text: "", after: 0, to: TO, state: SENDING, attachments: [picture] }] });
    const [only] = itemsOf(rows, { state: "waiting", stamps: createStamps(() => 1, 0, 1) });
    expect(only).toMatchObject({ kind: "user", text: "", attachments: [picture], delivery: "sending" });
    // the chat's own bubble is the one that draws it: the pictures stand alone when there are no words, as in the main chat, and the label reads them
    const messages = read("../../features/chat/Messages.tsx");
    expect(messages).toContain('{body.trim() === "" ? null : words}');
    expect(messages).toContain('body: body.trim() === "" && attached ? attachmentsLine(attached) : spoken');
    expect(read("./thread/Row.tsx")).toContain("UserBubble");
  });

  it("keeps the picture and no words when the session writes the lead and the note, and says what it was when read again with no picture", () => {
    const lead = "you said: See what I attached.\u2028\u2028The person attached these in Sylo. They are saved on this computer, so read them if they help:";
    const one = `${lead}\u2028- /w/.sylo-attachments/s/a.webp (picture)`;
    const three = `${one}\u2028- /w/.sylo-attachments/s/b.pdf (PDF)\u2028- /w/.sylo-attachments/s/c.txt (file)`;
    const took = [{ line: 0, block: 0, id: "1", attachments: [picture] }];
    const [kept] = foldLines([one], { harness: "claude", working: false, taken: took });
    expect(kept).toMatchObject({ kind: "you", key: "sent-1", text: "", attachments: [picture], taken: true });
    // a reopened session: the host deleted what it kept, there is no picture and no words, and the bubble is never empty and never the lead
    const [oneRow] = foldLines([one], { harness: "claude", working: false });
    const [threeRow] = foldLines([three], { harness: "claude", working: false });
    expect(oneRow).toMatchObject({ kind: "you", text: "Attachment" });
    expect(threeRow).toMatchObject({ kind: "you", text: "3 attachments" });
    expect(JSON.stringify([oneRow, threeRow])).not.toMatch(/See what I attached|attached these|\/w\//u);
    expect(attachmentsWords(0)).toBe("Attachment");
    expect(`${attachmentsWords(1)}${attachmentsWords(2)}`).not.toMatch(/\b(agent|assistant|bot)\b|[—–]/iu);
  });

  it("is kept on the device with the words, and read back only when each is a picture or file with a name", () => {
    const sent = { id: "1", text: "hi", after: 0, to: TO, state: DELIVERED };
    const run = (extra: object) => ({ v: 1, runs: { a: { host: "h", first: undefined, sent: [{ ...sent, ...extra }], markers: [], at: 1 } } });
    expect(isKeptWords(run({ attachments: [picture] }))).toBe(true);
    expect(isKeptWords(run({ attachments: [{ id: 3 }] }))).toBe(false);
    expect(isKeptWords(run({ attachments: Array.from({ length: REMOTE_ATTACH_MAX + 1 }, () => picture) }))).toBe(false);
    expect(isKeptWords(run({ attachments: Array.from({ length: REMOTE_ATTACH_MAX }, () => picture) }))).toBe(true);
    expect(isKeptWords(run({}))).toBe(true);
  });
});

describe("a send with pictures that was refused", () => {
  it("says what to do in plain short sentences, never the words agent, assistant or bot, and no dash", () => {
    for (const code of ["too_large", "not_found", "unsupported"]) {
      const words = refusalWords(code, undefined, "Studio", "Claude Code");
      expect(words.length, code).toBeGreaterThan(10);
      expect(words).not.toMatch(/\b(agent|assistant|bot)\b/i);
      expect(words).not.toMatch(/[—–]/);
    }
    expect(refusalWords("too_large", undefined, "Studio", "Claude Code")).toBe(
      "That picture or file is too big to send. Try a smaller one, or fewer. Nothing was sent.",
    );
    expect(refusalWords("not_found", "attached", "Studio", "Claude Code")).toBe(
      "A picture or file you added is no longer there. Add it again. Nothing was sent.",
    );
  });
});

describe("pictures and files to a session another program owns", () => {
  it("are not offered where the computer reaches the session through its owner, and are where it is the host's own", () => {
    const owned = { ...own, elsewhere: { program: "rs" as const }, deliver: true as const };
    expect(offersAttach(owned, live(true, true), false)).toBe(false);
    expect(offersAttach({ ...own, deliver: true as const }, live(true, true), false)).toBe(true);
  });
});

describe('the thread\'s "+" never goes away', () => {
  it("gives a reason wherever offersAttach says no, and none where it says yes", () => {
    expect(attachWhy(run, live(true), false)).toBeUndefined();
    expect(attachWhy(run, live(false), false)).toEqual(expect.any(String));
    expect(attachWhy(own, live(true, false), false)).toEqual(expect.any(String));
    expect(attachWhy({ ...run, harness: "codex" }, live(true), false)).toEqual(expect.any(String));
    expect(attachWhy(run, live(true), true)).toEqual(expect.any(String));
    expect(attachWhy(run, undefined, false)).toEqual(expect.any(String));
    expect(attachWhy(undefined, live(true), false)).toEqual(expect.any(String));
  });
});
