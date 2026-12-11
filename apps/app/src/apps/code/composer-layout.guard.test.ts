/**
 * Remote's composer and its new-session screen are the chat's own, laid out by the same numbers. Two things went wrong on the Sylo desktop and are held here:
 *
 *  1. The placeholder sat 4 pt from the capsule's edge, flush against it and off the chips over it. The chat's field starts after its "+"; a session of the person's own has no "+" (a run of Claude Code has one: ./attach.ts),
 *     so its field starts where the chips' own words do, and both the chips and the field read that edge from one place (features/chat/composer-field.ts).
 *  2. The sign-in banners were laid in the composer's slot, so each one made the list above it shorter, and the centred heading slid up under them. They are
 *     part of the empty state now: one scrolling column in flow with the heading, however many there are.
 */
import { describe, expect, it } from "vitest";

import { CHIP_INSET, FIELD_START_AFTER_BUTTON, FIELD_START_ALONE, fieldStart, TOOLS_INSET } from "@/features/chat/composer-field";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (path: string) => fs.readFileSync(filePathOf(new URL(path, import.meta.url)), "utf8");
const composer = read("../../features/chat/Composer.tsx");
const tools = read("./ComposerTools.tsx");
const fresh = read("./NewThread.tsx");
const thread = read("./CodeComposer.tsx");
const transcriptWeb = read("../../features/chat/Transcript.web.tsx");

describe("Remote's composer field inset", () => {
  it("starts the words where the chips' words start when nothing sits before the field, and after the button when something does", () => {
    expect(fieldStart(false)).toBe(TOOLS_INSET + CHIP_INSET);
    expect(fieldStart(false)).toBe(FIELD_START_ALONE);
    expect(fieldStart(true)).toBe(FIELD_START_AFTER_BUTTON);
    // the field is never tighter against the capsule's rounded end than the chips' own words are
    expect(FIELD_START_ALONE).toBeGreaterThanOrEqual(TOOLS_INSET + CHIP_INSET);
  });

  it("is read by the chips from the same numbers, with no inset of their own", () => {
    expect(tools).toMatch(/paddingHorizontal: TOOLS_INSET/);
    expect(tools).toMatch(/paddingHorizontal: CHIP_INSET/);
    expect(tools).not.toMatch(/paddingHorizontal: \d/);
  });

  it("is applied to the typed words and the placeholder together, from one value, and the chat's composer keeps no fixed start of its own", () => {
    expect(composer).toMatch(/const start = fieldStart\(plus\)/);
    expect(composer).toMatch(/paddingStart: start,/);
    expect(composer).toMatch(/style=\{\[styles\.hint, \{ start \}\]\}/);
    expect(composer).not.toMatch(/paddingStart: \d/);
    expect(composer).not.toMatch(/\bstart: \d/);
  });

  it("is the chat's own composer in Remote, given no style, inset or wrapper to move its field", () => {
    for (const where of [thread, fresh]) {
      const use = where.match(/<Composer\b[^>]*>/s)?.[0] ?? "";
      expect(use).not.toMatch(/\b(style|inset|padding|containerStyle)=/);
    }
  });
});

describe("Remote's new-session screen", () => {
  it("draws the heading and every banner in one scrolling column in the empty state, never in the composer's slot", () => {
    const slot = fresh.match(/composer=\{\s*(<Composer[\s\S]*?\/>)\s*\}\n\s*backdrop=/)?.[1] ?? "";
    expect(slot).toContain("<Composer");
    expect(slot).not.toMatch(/<Notice|problem|<StateCard/);
    const column = fresh.match(/<ScrollView[\s\S]*?<\/ScrollView>/)?.[0] ?? "";
    expect(column).toContain('accessibilityRole="header"');
    expect(column).toMatch(/hostWords\.line/);
    expect(column).toMatch(/\{problem\.words\}/);
  });

  it("centres the column when it fits and lets it scroll from its top when it does not", () => {
    expect(fresh).toMatch(/intro: \{ flexGrow: 1, justifyContent: "center"/);
    // a column that is only centred (no flexGrow, no scroll) overflows upward under the header once it is taller than the room
    expect(fresh).toMatch(/<ScrollView\s[^>]*contentContainerStyle=\{styles\.intro\}/);
  });

  it("leaves Banners.tsx to say the words, and places each banner in flow with its own margin", () => {
    const banners = read("./Banners.tsx");
    expect(banners).not.toMatch(/position: "absolute"/);
  });
});

describe("the web empty state clears the composer it sits above", () => {
  it("pads the empty box by the measured composer height, never a fixed 120 alone", () => {
    expect(transcriptWeb).toMatch(/paddingBottom: Math\.max\(EMPTY_FLOOR, composerH \+ EMPTY_CLEAR\)/);
    expect(transcriptWeb).toMatch(/emptyBox: \{ justifyContent: "center" \},/);
  });
});
