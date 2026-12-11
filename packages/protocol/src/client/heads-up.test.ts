// The `HeadsUp` component: up to three things that need the person now, each with its act and a way to let it go (capability `ui_heads_up`).
import { describe, expect, test } from "vitest";
import { ADVERTISED_CAPS, CAPS_MINOR, type Cap } from "./caps.ts";
import { headsUpBlock, readsEveryBlock, UI_BLOCK_CAPS, type UiHeadsUpItem, uiComponents, uiPlainText, uiTapWords, uiTextFor, validateUiBlock } from "./ui.ts";

const ITEM: UiHeadsUpItem = {
  kind: "waiting",
  title: "Maya needs a yes for Saturday",
  detail: "Dinner at Nopa, 7:30 pm",
  source: "email",
  time: "by 6 pm",
  act: { label: "Draft a reply to Maya", action: { kind: "reply", text: "Draft a reply to Maya about Saturday" } },
  later: { label: "Not now", action: { kind: "reply", text: "Not now: Maya needs a yes for Saturday" } },
};

/** An item with no time and no detail line, as the field is left out rather than set to nothing. */
const bare = ({ time: _time, detail: _detail, ...rest }: UiHeadsUpItem): UiHeadsUpItem => rest;

const read = (items: readonly UiHeadsUpItem[]) => validateUiBlock(headsUpBlock(items));

describe("HeadsUp", () => {
  test("arrives by capability, advertised beside the other block capabilities", () => {
    expect(uiComponents.find((each) => each.name === "HeadsUp")?.cap).toBe("ui_heads_up");
    expect(UI_BLOCK_CAPS).toContain("ui_heads_up");
    expect(ADVERTISED_CAPS).toContain("ui_heads_up");
  });

  test("reads back exactly as written, labels and sent words apart", () => {
    const bill = bare({ ...ITEM, kind: "bill", title: "Bill due" });
    const reading = read([ITEM, bill]);
    expect(reading.kind).toBe("ui");
    if (reading.kind === "ui") {
      expect(reading.root.children[0]).toEqual({
        type: "HeadsUp",
        items: [ITEM, bill].map(strip),
      });
    }
  });

  test("more than three items, an unknown kind or an empty list is not a card", () => {
    const first = (body: string): string | undefined => {
      const reading = validateUiBlock(body);
      return reading.kind === "ui" ? reading.root.children[0]?.type : undefined;
    };
    expect(first(headsUpBlock([ITEM]))).toBe("HeadsUp");
    expect(first(headsUpBlock([ITEM, ITEM, ITEM, ITEM]))).not.toBe("HeadsUp");
    expect(first(headsUpBlock([ITEM]).replace('"waiting"', '"mystery"'))).not.toBe("HeadsUp");
    expect(first("root = Stack([c1])\nc1 = HeadsUp([])")).not.toBe("HeadsUp");
  });

  test("a connection without the capability is told the plain lines", () => {
    const sent = `Heads up.\n\`\`\`sylo-ui\n${headsUpBlock([ITEM])}\n\`\`\``;
    const readAs = (...caps: Cap[]): string => uiTextFor(sent, { minor: CAPS_MINOR, caps: new Set(caps) });
    expect(readAs()).not.toContain("sylo-ui");
    expect(readAs()).toContain("- Maya needs a yes for Saturday");
    expect(readAs("ui_brief", "ui_map")).not.toContain("sylo-ui");
    expect(readAs("ui_heads_up")).toBe(sent);
    expect(readsEveryBlock({ minor: CAPS_MINOR, caps: new Set(["ui_brief", "ui_map"]) })).toBe(false);
    expect(uiPlainText(headsUpBlock([ITEM]))).toBe("- Maya needs a yes for Saturday: Dinner at Nopa, 7:30 pm (by 6 pm)");
  });
});

describe("HeadsUp taps", () => {
  test("every act and Not now is among the words a tap may send, so a tap on one is judged as the words of a block", () => {
    expect(uiTapWords(`\`\`\`sylo-ui\n${headsUpBlock([ITEM])}\n\`\`\``)).toEqual([
      "Draft a reply to Maya about Saturday",
      "Not now: Maya needs a yes for Saturday",
    ]);
  });
});

// `time` and `detail` are absent, not undefined, on a read item.
function strip(item: UiHeadsUpItem): UiHeadsUpItem {
  return JSON.parse(JSON.stringify(item)) as UiHeadsUpItem;
}
