import { describe, expect, it } from "vitest";

import { compilerEvents } from "./test-compiler";

// The React Compiler leaves a whole component as written when it cannot compile it: a disabled React hooks lint rule, a ref read or written in
// render, an operator it cannot lower (`??=`). Transcript sat uncompiled that way, and so did SyloBubble once a lint suppression came back into it:
// every closure and style they build was made again on each streamed draw. This runs the compiler itself (the plugin the build uses) over the
// files and asks what it compiled, so any cause shows, not only the ones a search of the source would think of.
const compiled = [
  { file: "Transcript.tsx", components: ["Transcript", "TranscriptScrollView"], cleanFile: true },
  // the rest of Messages.tsx has components the compiler skips (FlipHome has a suppression): these are the
  // rows a streamed reply draws, and they stay compiled
  { file: "Messages.tsx", components: ["UserBubble", "SyloBubble", "AssistantTurn", "Holdable"], cleanFile: false },
  // the words and blocks of a reply, in its one bubble: drawn on every streamed draw
  { file: "SyloParts.tsx", components: ["SyloParts", "Words", "GrowingBubble", "EasingBubble"], cleanFile: true },
] as const;

describe("chat list files stay under the React Compiler", () => {
  for (const { file, components, cleanFile } of compiled) {
    const events = compilerEvents(new URL(`./${file}`, import.meta.url));

    for (const name of components) {
      it(`${file}: ${name} is compiled`, () => {
        expect(events.filter((e) => e.kind === "CompileSuccess").map((e) => e.fn)).toContain(name);
      });
    }

    if (cleanFile) {
      it(`${file}: the compiler skips nothing`, () => {
        expect(events.filter((e) => e.kind !== "CompileSuccess")).toEqual([]);
      });
    }
  }
});
