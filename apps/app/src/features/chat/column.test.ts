import ts from "typescript";
import { describe, expect, test } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { layout } from "../../design/tokens";
import { desk, deskStart } from "../../nav/sylonav/desk";
import { chatColumn, chatMax, columnEdge, dockMax } from "./column";

// TypeScript's own reader: the app's tests have no Node types.
const read = (file: string) => {
  const text = ts.sys.readFile(filePathOf(new URL(file, import.meta.url)));
  if (text === undefined) throw new Error(`can't read ${file}`);
  return text;
};

describe("Chat's column", () => {
  /** The page beside the desktop window's sidebar, and Your Sylo's panel (400) when it's beside the page too. */
  const page = (windowW: number, sidebar: boolean, yourSylo = false) => windowW - (deskStart(windowW, sidebar) ?? 0) - (yourSylo ? 400 : 0);
  const cap = layout.chatWide;
  const gutters = 2 * layout.gutter.compact;

  test("on the desktop shell the column is the page less its gutters up to 792, centred", () => {
    expect(chatColumn(page(784, true), true)).toBe(396);
    expect(chatColumn(page(desk.breakpoint, true), true)).toBe(368);
    expect(chatColumn(page(1280, true, true), true)).toBe(492);
    expect(chatColumn(page(1280, true), true)).toBe(cap);
    expect(chatColumn(page(1600, true), true)).toBe(cap);
    expect(chatColumn(1840, true)).toBe(cap);
    expect(chatMax(1840, true)).toBe(cap);
  });

  test("off the shell the column is the page less its two gutters at every width: a phone, a Fold's inner screen, a tablet, a wide unfolded page", () => {
    for (const w of [320, 375, 390, 411, 599, 600, 700, 780, 839, 840, 1000, 1200, 1840, 2560]) {
      expect(chatColumn(w, false), `${w}`).toBe(w - gutters);
      expect(chatMax(w, false), `${w}`).toBe(w - gutters);
      expect(columnEdge(w, false), `${w}`).toBe(layout.gutter.compact);
    }
    expect(chatColumn(780, false)).toBe(748);
    expect(chatColumn(1200, false)).toBe(1168);
    expect(chatColumn(20, false)).toBe(0);
  });

  test("the shell, not the width, decides: the same page is capped on the shell and full off it", () => {
    expect(chatColumn(1200, true)).toBe(cap);
    expect(chatColumn(1200, false)).toBe(1200 - gutters);
    expect(chatMax.length).toBe(2);
  });

  test("everything in Chat that sizes itself to the column asks for it, and none takes the window's width", () => {
    for (const file of ["./EmptyState.tsx", "./cards/CardsStrip.tsx", "./cards/requests/OtpCard.tsx", "./approval/ApprovalCard.tsx"]) {
      const text = read(file);
      expect(text, file).toMatch(/useChatColumn\(\)/);
      expect(text, file).not.toMatch(/layout\.chatColumn|width: windowW/);
    }
  });
});

describe("Chat's widest column", () => {
  test("on the shell is 792 wide (the bubbles' left edge at 270, the right at 1061)", () => {
    expect(chatMax(1840, true)).toBe(layout.chatWide);
    expect(layout.chatWide).toBe(1061 - 270 + 1);
  });

  test("the composer's dock is the column and its two gutters, so the capsule's edges are the bubbles'", () => {
    expect(dockMax(layout.chatWide)).toBe(layout.chatWide + 2 * layout.gutter.compact);
    expect(dockMax(640)).toBe(640 + 2 * layout.gutter.compact);
  });

  test("the shell fact comes from the shell's geometry and the page is one for the column and the widest", () => {
    const hook = ts.sys.readFile(filePathOf(new URL("./useChatColumn.ts", import.meta.url))) ?? "";
    expect(hook).toMatch(/shell: shell\.sidebar/);
    expect(hook).toMatch(/page: shell\.main - dock/);
    expect(hook).toMatch(/chatMax\(page, shell\)/);
    expect(hook).toMatch(/chatColumn\(page, shell\)/);
    expect(layout).not.toHaveProperty("chatReading");
  });

  test("the transcript's rows, its dock and the held rows' layer take the widest from one place, not the phone's token", () => {
    for (const file of ["./Transcript.web.tsx", "./Transcript.tsx", "./HeldRowsLayer.tsx", "./ChatBones.tsx"]) {
      const text = read(file);
      expect(text, file).toMatch(/useChatMax\(\)/);
      expect(text, file).not.toMatch(/layout\.chatColumn/);
    }
  });

  test("the list draws a row once and again only when its extra data changes, so both transcripts put the widest in it: a window that changes size reaches the rows", () => {
    for (const file of ["./Transcript.web.tsx", "./Transcript.tsx"]) {
      const text = read(file);
      expect(text, file).toMatch(/useMemo\(\(\) => \(\{ extraData, colMax \}\)/);
      expect(text, file).toMatch(/extraData=\{listExtra\}/);
    }
  });
});

describe("The header's buttons, the bubbles and the composer stand on one column", () => {
  const gutter = layout.gutter.compact;
  const pages = [360, 390, 430, 599, 700, 744, 780, 824, 884, 1200, 1840];

  /** The bubbles' column left edge: the column is centred in the page and `chatColumn` wide. */
  const bubbleLeft = (page: number, shell: boolean) => (page - chatColumn(page, shell)) / 2;
  /** The composer capsule's left edge: its dock is centred, `dockMax` wide at most, and pads each side by the gutter. */
  const composerLeft = (page: number, shell: boolean) => (page - Math.min(page, dockMax(chatMax(page, shell)))) / 2 + gutter;

  test.each(pages.flatMap((p) => [[p, false] as const, [p, true] as const]))(
    "a page %i wide (shell %s): the ≡ button's left edge is the bubbles' and the composer's, and the last button's right edge the column's",
    (page, shell) => {
      const menuLeft = columnEdge(page, shell);
      expect(menuLeft, "≡ left = bubbles' left").toBe(bubbleLeft(page, shell));
      expect(menuLeft, "≡ left = composer's left").toBe(composerLeft(page, shell));
      expect(page - menuLeft, "last button right = the column's right").toBe(bubbleLeft(page, shell) + chatColumn(page, shell));
    },
  );

  test("off the shell the edge is the gutter every other tab keeps; on it, the capped column's side room", () => {
    expect(columnEdge(780, false)).toBe(gutter);
    expect(columnEdge(1200, false)).toBe(gutter);
    expect(columnEdge(1840, true)).toBe((1840 - layout.chatWide) / 2);
  });

  test("the chat's header, Remote's own header and the side chat's menu take their side room from the column, never a gutter or a number of their own", () => {
    for (const file of ["./ChatHeader.tsx", "../../apps/code/CodeHeader.tsx", "../../app/(app)/chat/index.tsx"]) {
      const text = read(file);
      expect(text, file).toMatch(/useColumnEdge\(\)/);
      expect(text, file).not.toMatch(/END_PAD/);
    }
    // the transcript's dock still pads by the gutter inside the column's two gutters: the capsule's edge is the column's
    expect(read("./Transcript.tsx")).toMatch(/maxWidth: dockMax\(colMax\)/);
    expect(read("./Transcript.web.tsx")).toMatch(/maxWidth: dockMax\(colMax\)/);
  });
});
