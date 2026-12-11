// The shape of a reply is one line after the person's message and a task's brief, in the lab family only.
import type { ChatView } from "@sylo/loop/chats";
import type { RunsHost, RunsOptions } from "@sylo/loop/runs";
import type { TurnsHost } from "@sylo/loop/turns";
import { describe, expect, it, vi } from "vitest";
import { loopRuns, loopTurns, REPLY_SHAPE_LINE } from "./loop-wiring.ts";

// The chat the one host is made for.
const NO_CHAT_VIEW = {
  thread: () => undefined,
  current: () => undefined,
  answering: () => undefined,
  placing: () => undefined,
  reading: () => [],
  windowed: () => undefined,
} satisfies ChatView;

const seen = vi.hoisted(() => ({ turns: undefined as TurnsHost<unknown> | undefined, runs: undefined as RunsHost<unknown> | undefined }));
vi.mock("@sylo/loop/chats", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sylo/loop/chats")>()),
  // biome-ignore lint/style/useNamingConvention: the module's own export name
  Turns: class {
    constructor(host: TurnsHost<unknown> | ((chat: ChatView) => TurnsHost<unknown>)) {
      seen.turns = typeof host === "function" ? host(NO_CHAT_VIEW) : host;
    }
  },
}));
vi.mock("@sylo/loop/runs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sylo/loop/runs")>()),
  // biome-ignore lint/style/useNamingConvention: the module's own export name
  Runs: class {
    constructor(host: RunsHost<unknown>) {
      seen.runs = host;
    }
  },
}));

const installed = async () => ({ skills: [], off: [] });

describe("the reply shape line", () => {
  it("is 762 characters (868 before its link sentence went), and the loop sets it", () => {
    expect(REPLY_SHAPE_LINE).toHaveLength(762);
  });

  it("asks for a numbered list for every how-to, never the steps in a paragraph", () => {
    expect(REPLY_SHAPE_LINE).toMatch(/how to do something[^.]*\) is the opener sentence and then a numbered list/u);
    expect(REPLY_SHAPE_LINE).toContain("never the steps run together in a paragraph");
    // a number alone on its own line drew the step apart from its number
    expect(REPLY_SHAPE_LINE).toContain('the number and its words on one line ("1. Fill the tank")');
    // one long question qualifies for heads, and the line says nothing of links: the pages the work read are named by code
    expect(REPLY_SHAPE_LINE).toContain("From about 150 words or three paragraphs, split it into two to four parts");
    expect(REPLY_SHAPE_LINE).not.toMatch(/link|address|\]\(/iu);
  });

  it("follows a chat message in the loop, even where no skill or apps hint is given", async () => {
    loopTurns(installed, {} as TurnsHost<unknown>, false);
    expect(await seen.turns?.skillHint?.("is it legal to drink beer in a paper bag", [1])).toContain(REPLY_SHAPE_LINE);
  });

  it("is not on a draft asked for alone", async () => {
    loopTurns(installed, {} as TurnsHost<unknown>, false);
    expect((await seen.turns?.skillHint?.("draft a text to my landlord, just the draft", [1])) ?? "").not.toContain(REPLY_SHAPE_LINE);
  });

  it("follows a task's first message in the loop", async () => {
    loopRuns(installed, {} as RunsHost<unknown>, {} as RunsOptions);
    expect(await seen.runs?.skillHint?.("r-1", "find three coffee shops near the park", false)).toContain(REPLY_SHAPE_LINE);
  });
});
