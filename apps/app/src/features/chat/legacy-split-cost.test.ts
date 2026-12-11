// What putting old split replies back together costs each draw of the chat. A reply written before the cutover is looked at for a `sylo-ui` block
// (a block is never joined): the thread keeps an item the same object until it changes, so that look is made once per item, not on every draw.
import { describe, expect, test, vi } from "vitest";
import type { ThreadItem } from "@/core/chat/thread";

const looks = vi.hoisted(() => ({ n: 0 }));
vi.mock("./ui/blocks", async (importOriginal) => {
  const real = await importOriginal<typeof import("./ui/blocks")>();
  return {
    ...real,
    hasUiBlock: (text: string) => {
      looks.n += 1;
      return real.hasUiBlock(text);
    },
  };
});

import { joinLegacySplit, LEGACY_SPLIT_UNTIL } from "./legacy-split";

const OLD = LEGACY_SPLIT_UNTIL - 30 * 86_400_000;

/** 500 old replies, each its own turn after a message of yours: nothing joins, and every reply is a part that could. */
function history(): ThreadItem[] {
  const items: ThreadItem[] = [];
  for (let n = 0; n < 500; n++) {
    items.push({ kind: "person", key: `p:c${n}`, text: `question ${n}`, status: "sent", seq: 2 * n + 1, at: OLD + n } as ThreadItem);
    items.push({
      kind: "sylo",
      key: `s:m${n}`,
      text: `Answer ${n}.\n\nWith a second paragraph.`,
      isStreaming: false,
      seq: 2 * n + 2,
      at: OLD + n,
      turn: `t${n}`,
    } as ThreadItem);
  }
  return items;
}

describe("old replies on each draw", () => {
  // breaks when every draw looks for a block in every old reply again (twice each), though none of them changed
  test("a draw where only the reply being written changed looks at no old reply again", () => {
    const items = history();
    joinLegacySplit([...items, { kind: "sylo", key: "s:w", text: "I am wri", isStreaming: true, turn: "tw" } as ThreadItem]);
    looks.n = 0;
    const next = joinLegacySplit([...items, { kind: "sylo", key: "s:w", text: "I am writing", isStreaming: true, turn: "tw" } as ThreadItem]);
    expect(next).toHaveLength(1001);
    expect(looks.n).toBe(0);
  });
});
