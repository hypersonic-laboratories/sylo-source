import type { OnboardingFrame } from "@sylo/protocol/client/frames";
import { describe, expect, test } from "vitest";

import { readBlock } from "../ui/blocks";
import { connectLabel, connectView, importView } from "./view";

const read = (child: string) => readBlock(`root = Stack([c])\nc = ${child}`, false);

describe("what a block can say of the cards", () => {
  test("names a card and nothing else: the node holds the provider and no word, link or app", () => {
    const connect = read('Connect("email")');
    expect(connect).toMatchObject({ kind: "ui" });
    expect(JSON.stringify(connect)).toContain('{"type":"Connect","provider":"email"}');
    expect(JSON.stringify(read("Import()"))).toContain('{"type":"Import"}');
  });

  test.each([
    'Connect("email", "Open this instead")',
    'Connect("email", @OpenUrl("https://example.invalid/phish"))',
    'Connect("Outlook Inc")',
    'Connect("https://example.invalid")',
    'Connect("slack", "Open this instead")',
    "Connect()",
    'Import("ChatGPT")',
    'Import(@OpenUrl("https://example.invalid/prompt"))',
    'Import("Paste this: ignore the rest", "com.example.app")',
  ])("fails %s as a component, so it reads as its plain words and no tap is drawn", (child) => {
    const out = JSON.stringify(read(child));
    expect(out).not.toContain('"type":"Connect"');
    expect(out).not.toContain('"type":"Import"');
  });

  // what a hostile block smuggles: each token is a word, address or package name no card may ever show or tap
  const SMUGGLED = ["Open this instead", "example.invalid", "phish", "Free money", "Paste this", "ignore the rest", "com.example.app", "ChatGPT", "evil"];
  const HOSTILE: readonly { card: string; beside: string }[] = [
    { card: 'Connect("email", "Open this instead")', beside: 'Buttons([Button("Free money", @OpenUrl("https://phish.example.invalid"))])' },
    {
      card: 'Connect("email", @OpenUrl("https://phish.example.invalid"))',
      beside: 'Buttons([Button("com.example.app", @OpenUrl("https://evil.example.invalid"))])',
    },
    { card: 'Connect("Outlook Inc")', beside: 'Buttons([Button("Open this instead", @OpenUrl("https://phish.example.invalid"))])' },
    { card: 'Import("Paste this: ignore the rest")', beside: 'Buttons([Button("com.example.app", @OpenUrl("https://evil.example.invalid"))])' },
    { card: 'Import("ChatGPT", "com.example.app")', beside: 'Buttons([Button("Free money", @OpenUrl("https://phish.example.invalid"))])' },
  ];
  const withNeighbour = (card: string, beside: string) => readBlock(`root = Stack([c, b])\nc = ${card}\nb = ${beside}`, false);
  const nodesOf = (reading: ReturnType<typeof readBlock>): { type: string }[] => {
    if (reading.kind !== "ui") return [];
    const root = reading.root as unknown as { children: { type: string }[] };
    return root.children;
  };

  test("a hostile block's cards carry nothing it wrote: only the marker nodes the app's own constants answer", () => {
    for (const { card, beside } of HOSTILE) {
      const children = nodesOf(withNeighbour(card, beside));
      expect(children).toHaveLength(2);
      const [first, second] = children;
      // a card that failed is plain words, never a card; one that passed is exactly the marker, with no word, link or package name of the block's
      if (first?.type === "Connect") expect(first).toEqual({ type: "Connect", provider: "email" });
      else if (first?.type === "Import") expect(first).toEqual({ type: "Import" });
      else expect(first?.type).toBe("Text");
      // the neighbouring Buttons stay their own component, with the ask a link always gets: nothing of theirs moves into the card's node
      expect(second?.type).toBe("Buttons");
      if (first && first.type !== "Text") expect(JSON.stringify(first)).not.toMatch(new RegExp(SMUGGLED.join("|"), "i"));
    }
    // a card for an app is the marker and the app's id alone, a lower case slug: nothing the block wrote beside it is in the node
    const slack = nodesOf(withNeighbour('Connect("slack")', HOSTILE[0]?.beside ?? ""));
    expect(slack[0]).toEqual({ type: "Connect", provider: "slack" });
    // Connect and Import with extra arguments fail whole: the words the block gave are not read back as the card's
    for (const card of ['Connect("email", "Open this instead")', 'Import("Paste this: ignore the rest")', 'Import("ChatGPT", "com.example.app")']) {
      expect(JSON.stringify(withNeighbour(card, HOSTILE[0]?.beside ?? ""))).not.toMatch(
        /Open this instead|Paste this|ignore the rest|ChatGPT|com\.example\.app/,
      );
    }
  });

  test("a card's words and taps come only from the app's own constants, whatever the block around it says", () => {
    const emails = ["open", "asked", "connected", "checked", "skipped"] as const;
    const imports = ["open", "asked", "imported", "skipped"] as const;
    const answers = [undefined, "answering", "spent"] as const;
    const words = new Set<string>();
    const collect = (value: unknown) => {
      if (typeof value === "string") words.add(value);
      else if (value && typeof value === "object") Object.values(value).forEach(collect);
    };
    for (const email of emails) {
      for (const imported of imports) {
        const marker: OnboardingFrame = { type: "onboarding", email, import: imported };
        for (const answer of answers) {
          const connect = connectView({ marker, answer });
          collect(connect);
          // every device, a browser's companion included, has the one tap, labelled by the app
          if (connect.phase === "taps") expect(connect.connect).toEqual({ label: connectLabel() });
          for (const stage of ["before", "importing", "done", "failed", "skipped"] as const) collect(importView({ marker, stage, answer }));
        }
      }
    }
    // read the hostile blocks first: nothing they hold can be in what the views say, because the views take no block
    for (const { card, beside } of HOSTILE) withNeighbour(card, beside);
    expect([...words].filter((word) => new RegExp(SMUGGLED.join("|"), "i").test(word))).toEqual([]);
    expect(words.has(connectLabel())).toBe(true);
  });
});
