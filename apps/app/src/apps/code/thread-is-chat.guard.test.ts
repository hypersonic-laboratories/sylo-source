/**
 * A Remote thread is the main chat's screen, with nothing of Remote's drawn between: the chat's header over the chat's transcript and composer, and no top
 * bar, button or message row of its own. The tool calls are the one thing it leaves out, until Remote's settings show them.
 */
import { describe, expect, it } from "vitest";

import { chatDraft, getDraft } from "@/features/chat/draft";
import { mayOpen } from "@/features/chat/ui/may-open";
import { filePathOf } from "../../../test-support/file-path";
import { draftOf } from "./data/scopeStore";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (path: string) => fs.readFileSync(filePathOf(new URL(path, import.meta.url)), "utf8");
const thread = read("./thread/ThreadView.tsx");
const row = read("./thread/Row.tsx");
const items = read("./thread/items.ts");
const ownBubble = read("./thread/OwnBubble.tsx");
const remoteComposer = read("./CodeComposer.tsx");
const fresh = read("./NewThread.tsx");
const screen = read("./CodeScreen.tsx");
const tasksSheet = read("./TasksSheet.tsx");
const sidebar = read("./CodeSidebarColumn.tsx");
const messages = read("../../features/chat/Messages.tsx");
const stream = read("../../fx/StreamingText.tsx");
const frame = read("../../features/chat/ThreadFrame.tsx");
const composer = read("../../features/chat/Composer.tsx");
const chatScreen = read("../../app/(app)/chat/index.tsx");
const rowStamp = read("../../features/chat/RowStamp.tsx");
const attachments = read("../../features/chat/attachments/AttachmentsBlock.tsx");

describe("a Remote thread", () => {
  it("is drawn by the chat's own transcript, composer and rows, under the chat's own header", () => {
    // the one thread: the chat's frame and scope over a list of Remote's own, whose rows are drawn with the chat's own message pieces
    expect(thread).toContain('from "@/features/chat/ThreadFrame"');
    expect(thread).toContain("<ChatList");
    expect(row).toContain('from "@/features/chat/Messages"');
    expect(remoteComposer).toContain('from "@/features/chat/Composer"');
    expect(remoteComposer).toMatch(/<Composer name=\{program\.label\}/);
    expect(thread).toContain("<CodeComposer");
    expect(thread).not.toMatch(/<Composer\b/);
  });

  it("draws no wait layer around the thread: the rows the last visit kept are the first frame, and only an empty thread that is still reading says so", () => {
    expect(thread).not.toMatch(/placeholder=/);
    expect(thread).not.toContain("<ChatBones");
    expect(thread).not.toContain("<ThreadWait");
    expect(thread).not.toMatch(/HOLD_MAX|setGivenUp|setSettledFor|onDrawn|wait\?\.release|layerGone/);
    expect(thread).toMatch(/thread\.phase === "loading" && items\.length === 0 && !thread\.refusal \? <StillReading/);
  });

  it("draws no top bar of Remote's own, and no finished-session block in place of the composer", () => {
    expect(thread).not.toMatch(/<Bar\b[^>]*title=\{session\.title\}/);
    expect(thread).not.toContain("New session in this folder");
    // Remote's own header (./CodeHeader.tsx): ≡ and the name, never the main chat's bust, name pill and circles
    expect(thread).toContain("<CodeHeader");
    expect(thread).not.toMatch(/<ChatHeader/);
  });

  it("draws the tool calls as one quiet card of steps in the thread, with no setting of Remote's to ask for them", () => {
    // the one setting the thread reads is where pictures open (`picturesInPanel`); the tool calls have none of their own to ask for them (`tools`)
    expect(thread).not.toMatch(/useCodeSettings\(\(s\) => s\.tools\b/);
    expect(row).toContain("stepLine");
    expect(row).toContain("summarize");
  });

  it("shows the session's background tasks through the chat's own circle and rows, in the same untrusted scope", () => {
    expect(thread).toContain("<SessionTasks sessionKey={sessionKey} tasks={tasks} onOpen={setTasksOpen} />");
    // and on a wide window the same rows in the right-hand panel's pane (./TasksSheet.tsx `TasksPaneBody`)
    expect(tasksSheet).toContain("export function TasksPaneBody(");
    expect(tasksSheet).toContain('from "@/features/background/TasksCircle"');
    // the page of a task is the chat's transcript with the chat's rows (./TaskTranscript.tsx), in the same untrusted scope
    const taskTranscript = read("./TaskTranscript.tsx");
    for (const piece of ['from "@/features/chat/Messages"', 'from "@/features/chat/ThreadFrame"', 'from "@/features/chat/Transcript"']) {
      expect(taskTranscript).toContain(piece);
    }
    expect(tasksSheet).toContain("DetailSheet");
    expect(taskTranscript).toMatch(/store, trusted: false, can: \{ hold: false/);
    expect(taskTranscript).toContain("<ThreadFrame value={scope}>");
    expect(tasksSheet).not.toMatch(/<ThreadScope[ >]/);
  });

  it("is not trusted: its words never become a block or a held card, and its links open on a tap with no question", () => {
    // the scope says so, and the thread is drawn through the frame that applies it (never through the bare scope, which would leave links opening on a tap)
    expect(thread).toMatch(/trusted: false,/);
    expect(thread).toContain("<ThreadFrame value={scope}>");
    expect(thread).not.toMatch(/<ThreadScope[ >]/);
    expect(frame).toMatch(/value\.trusted \? rows : <AskBeforeOpening openFile=\{value\.openFile\}>/);
    // the row reads what its words are through the one function that refuses an untrusted thread, with the scope's own flag
    expect(messages).toContain("wordsKind(body, turn.textDone, trusted)");
    expect(messages).toMatch(/const \{ trusted \} = useThreadScope\(\);/);
    expect(messages).not.toMatch(/\bhasUiBlock\(|\bheldLineOf\(|\bliteralText\(/);
    // a link in the words, and the accessibility action for it, go through the opener the scope sets
    // (the third and fourth are the sources pill's, in the words and as a message's footer: both open its links through the same opener)
    expect(stream.match(/use\(LinkOpen\)/g)?.length).toBe(4);
    expect(stream).toContain("<SourceChips run={run} open={linkOpen} />");
    expect(messages).toContain("run: () => openFromWords(l.href)");
  });

  it("opens only a web address, of any kind: a phone number, a link into the chat or any other scheme opens nothing", () => {
    expect(mayOpen("https://example.com/a")).toBe(true);
    expect(mayOpen("http://example.com")).toBe(true);
    for (const href of ["http://localhost:4890/?scene=a&api=http://localhost:5010&dev=0", "http://192.168.1.20:3000/a?b=c#d", "http://[::1]:8080/"]) {
      expect(mayOpen(href), href).toBe(true);
    }
    for (const href of ["tel:+15551234567", "sylo://message/abc", "javascript:alert(1)", "file:///etc/passwd", "mailto:a@b.co", "data:text/html,<b>x</b>"]) {
      expect(mayOpen(href), href).toBe(false);
    }
  });

  it("keeps its own draft for each session, never the words typed to your Sylo", () => {
    expect(thread).toMatch(/draftOf\(sessionKey\)/);
    expect(thread).toMatch(/trusted: false,\s*draft,/);
    // the composer, its attachments line and the reference chip read the thread's draft, not the module's
    expect(composer).toContain("const draft = useThreadDraft();");
    const a = draftOf("session-a");
    const b = draftOf("session-b");
    expect(draftOf("session-a")).toBe(a);
    expect(a).not.toBe(b);
    expect(a).not.toBe(chatDraft);
    chatDraft.set("words to my Sylo");
    a.set("words to a session");
    expect(getDraft()).toBe("words to my Sylo");
    expect(a.get()).toBe("words to a session");
    expect(b.get()).toBe("");
    chatDraft.set("");
    expect(a.get()).toBe("words to a session");
  });

  it("names its header's buttons for what they do here, not for the chat, and no two buttons on a screen share a name", () => {
    // ≡ is "Sessions" (the chat's menu button, said as what it is here). No compose button (the sidebar has the only new-session button), no history button and no ⋯
    const bar = read("./CodeHeader.tsx");
    expect(bar).toContain("said={{ label: t`Sessions`, hint: t`Your coding sessions and apps` }}");
    expect(thread).not.toMatch(/New side chat|square\.and\.pencil|onNewChat/);
    expect(thread).not.toContain("onHistory");
    expect(fresh).not.toContain("onHistory");
    expect(fresh).not.toContain("onNewChat");
    // the new-session screen has the same header, with "New session" for its name: no compose, no history, no ⋯
    expect(fresh).toContain("<CodeHeader");
    expect(fresh).not.toMatch(/NewSessionHeader|onMore/);
    expect(bar).not.toMatch(/onMore|history/);
  });

  it("starts a session on the same screen: the chat's pieces, an untrusted scope of its own, the field focused", () => {
    for (const piece of ['from "@/features/chat/Transcript"', 'from "@/features/chat/Composer"', 'from "@/features/chat/ThreadFrame"']) {
      expect(fresh).toContain(piece);
    }
    expect(fresh).toMatch(/store, trusted: false, draft/);
    expect(fresh).toContain("<ThreadFrame value={scope}>");
    expect(fresh).toContain("field.current?.focus()");
    expect(fresh).not.toMatch(/<Bar\b/);
  });

  it("leaves the width to the shared chat column, and has no way out of the app of its own", () => {
    for (const file of [fresh, screen, sidebar]) {
      expect(file).not.toMatch(/maxWidth|chatColumn|PageFrame/);
      expect(file).not.toMatch(/onBack|leaveTo|leaveRemote|<Bar\b/);
    }
    // the thread's own column is the chat's shared width, never a number of its own
    expect(thread).toContain("useChatMax()");
    expect(thread).toContain("threadMax(colMax)");
    expect(thread).not.toMatch(/chatColumn|PageFrame/);
    expect(thread).not.toMatch(/onBack|leaveTo|leaveRemote|<Bar\b/);
  });

  it("gives its transcript a list handle: the web twin follows the end only through one, so a composer that grows (a refusal note, a second row of chips) would leave the newest row under it", () => {
    expect(fresh).toMatch(/<Transcript\b[^>]*\blistRef=\{listRef\}/s);
    expect(fresh).toMatch(/const listRef = useRef<LegendListRef>\(null\)/);
    // the thread's own list is handed its handle the same way, and the send and the jump scroll through it
    expect(thread).toMatch(/<ChatList\s[^>]*\bref=\{listRef\}/s);
    expect(thread).toMatch(/const listRef = useRef<ChatListHandle>\(null\)/);
    expect(thread).toContain("listRef.current?.scrollToBottom(true)");
  });

  it("draws the time between messages through the chat's one RowStamp, decided by its one stampOver, with no marker of its own in either screen", () => {
    expect(chatScreen).toContain('from "@/features/chat/RowStamp"');
    expect(chatScreen).toMatch(/const stamp = (?:note \? null : )?stampOver\(prev, item, Date\.now\(\)/);
    expect(chatScreen).toContain("<RowStamp label={stamp} />");
    expect(chatScreen).toContain("topOf(gap, stamp, prev)");
    expect(chatScreen).not.toMatch(/stampLabel|stampsBefore|STAMP_ABOVE|styles\.stamp/);
    // the thread draws the time through the same RowStamp; its list items decide where one goes with the chat's own stampsBefore, and the row has no marker of its own
    expect(row).toContain('from "@/features/chat/RowStamp"');
    expect(row).toContain("<RowStamp label={l.stamp} />");
    expect(items).toContain('from "@/features/chat/stamps"');
    expect(items).toMatch(/stampsBefore\(lastTime \|\| undefined, at\)/);
    expect(row).not.toMatch(/stampLabel|stampsBefore|styles\.stamp/);
    expect(rowStamp).toMatch(/export function stampOver\(/);
    expect(rowStamp).toMatch(/export const STAMP_ABOVE = /);
  });

  it("opens a picture in a user's bubble through the chat's own AttachmentsBlock and Lightbox", () => {
    // the bubble is the chat's UserBubble, which draws the pictures and files through AttachmentsBlock, which opens the one Lightbox
    expect(row).toMatch(/import \{ Holdable, replyHolds, UserBubble \} from "@\/features\/chat\/Messages"/);
    expect(row).toContain("<UserBubble item={l.item} thumbs />");
    expect(ownBubble).toContain("<AttachmentsBlock refs={attached} thumbs />");
    expect(messages).toContain("<AttachmentsBlock refs={attached} thumbs={thumbs} />");
    expect(attachments).toMatch(/import \{ Lightbox \} from "\.\/Lightbox"/);
    expect(attachments).toContain("<Lightbox pictures={pictures}");
  });
});
