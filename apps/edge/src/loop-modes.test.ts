// The one loop (src/loop-wiring.ts): the object's turns and tasks are built in the lab loop whatever the deployment, account, list, setting or work held says, the
// keys older builds kept for a mode are removed, and the loop's skill hints and guide gate work as they did.
import type { CommandGate } from "@sylo/cli/autonomy";
import { type InstalledSkill, LAB_SKILLS } from "@sylo/loop/mode-skills";
import { describe, expect, it } from "vitest";
import { forgetLeftModeKeys, guideGate, packMatched, skillHintFor } from "./loop-wiring.ts";

describe("the one loop", () => {
  it("removes the keys an older build kept for the mode in effect, and nothing else", () => {
    const kept = new Map<string, unknown>([
      ["loop_mode.setting", "router"],
      ["loop_mode.work", { mode: "lab", open: [] }],
      ["other", 1],
    ]);
    const kv = { delete: (key: string) => kept.delete(key) } as unknown as SyncKvStorage;
    forgetLeftModeKeys(kv);
    expect([...kept.keys()]).toEqual(["other"]);
  });
});

describe("an ask about your Sylo itself", () => {
  const view = { installed: [], off: [] };
  const skills = () => LAB_SKILLS;

  it("gives the about-your-sylo guide for features, differences, privacy, open source and self-hosting, and for no errand", () => {
    for (const ask of [
      "What are your main features and how are you different from Muse?",
      "what can you do for me",
      "Is my data private?",
      "are you open source",
      "can I host you myself",
      "how are you different from ChatGPT",
      "compare you to Siri",
      "what are you?",
      "what are your main features and how are you different from Muse?",
      "what can you do, and what makes you different from Muse?",
      "What are your main features and how are you different from Muse",
      "main features? how are you different from Muse?",
      "tell me what you do and how you compare to ChatGPT",
      "how do you compare with Claude",
      "you vs Muse",
      "Muse or you, which is better?",
      "what's the difference between you and ChatGPT",
      "why should I use you instead of Siri",
      "what features do you have",
      "list your features",
      "what are you capable of?",
      "what can you help me with?",
      "tell me about yourself",
      "what is Sylo?",
      "what\u2019s your edge over Muse",
      "are my messages private?",
      "how private are you really",
      "who can see my data",
      "do you read my messages?",
      "what about your privacy",
      "is the code open source?",
      "can I self-host you",
      "can I run you on my own computer?",
      "can I run you locally on my mac",
      "is there an offline version of you",
      "can you run locally on my mac",
      "can I self host it?",
      "can you run offline",
    ]) {
      expect(packMatched(skills(), ask, false, view), ask).toContain("about-your-sylo");
    }
    for (const ask of [
      "what are you doing tonight",
      "what do you do on weekends",
      "what can you do about my bill",
      "is my data safe to send to the bank",
      "compare claude and gemini pricing",
      "how is this better than the other hotel you found",
      "change my privacy settings on Instagram",
      "what can you help me with on this email thread from my landlord",
      "how do you spell privacy",
      "find me an open source pdf editor",
      "what's the best open source note app",
      "find the source code of the bug in my repo",
      "how do I self-host vaultwarden",
      "self hosted notes app recommendation",
      "can you run this on my mac",
      "can I self host vaultwarden",
      "can you work offline on this doc",
      "can you run a script on my own computer",
      "how safe is this neighborhood",
      "how safe is it to drive in snow",
      "how do you compare prices",
      "is it better than chatgpt at math",
      "how is that different from siri",
      "what are you able to do about the flight",
      "do you read my messages from mom",
      "who can see my data on this shared doc",
      "do you read my mail from Amazon and find the receipt",
      "which is better, claude or chatgpt, for writing a cover letter",
      "what is the difference between a roth and a traditional ira",
      "book me a table for two on friday",
      "what is the weather like tomorrow",
      "remind me to call the garage at 9",
    ]) {
      expect(packMatched(skills(), ask, false, view), ask).not.toContain("about-your-sylo");
    }
  });

  it("puts the guide's text into the turn for an ask about itself, and not for another ask or a task's brief", () => {
    const ask = "what are your main features and how are you different from Muse?";
    const hint = skillHintFor(ask, false, undefined, view) ?? "";
    expect(hint).toContain("# About your Sylo");
    expect(hint).toContain("keys that live only on their own devices");
    expect(hint).not.toContain("short:");
    expect(hint).not.toContain("two or three sentences");
    expect(hint).not.toContain("a few short lines");
    expect(hint).not.toContain("sylo skill read --name about-your-sylo");
    expect(skillHintFor(ask, true, undefined, view) ?? "").not.toContain("# About your Sylo");
    expect(skillHintFor("remind me to call the garage at 9", false, undefined, view) ?? "").not.toContain("# About your Sylo");
  });

  it("holds the facts: apps, skills and souls, the open bundle, sealed keys on their devices, zero retention, their own computer, and where its code is published", () => {
    const text = (skills().making ?? []).find((each) => each.id === "about-your-sylo")?.body ?? "";
    const published = ["github.com/hypersonic-laboratories/sylo-source", "AGPL-3.0", "don't offer Use your own server yet"];
    for (const fact of [".sylo", "keys", "ciphertext", "zero data retention", "their own computer", "Vault", ...published]) {
      expect(text, fact).toContain(fact);
    }
    expect(text).not.toContain("not published");
  });
});

describe("an app ask", () => {
  it("is the create-an-app guide a brief about making an app matches, and no other brief", () => {
    const skills = LAB_SKILLS;
    expect(packMatched(skills, "make me a timer app", true, { installed: [], off: [] })).toContain("create-an-app");
    expect(packMatched(skills, "I want a dashboard for my spending", true, { installed: [], off: [] })).toContain("create-an-app");
    expect(packMatched(skills, "what is the weather like tomorrow", true, { installed: [], off: [] })).not.toContain("create-an-app");
  });
});

describe("the gate of a read of the mode's own guide (guideGate)", () => {
  const mine = (id: string, source: InstalledSkill["source"]): InstalledSkill => ({
    id,
    title: id,
    subtitle: "",
    words: [],
    asks: [],
    source,
    outside: source === "url",
  });
  const Refused = { code: "refused" } as never;
  const read = (name: string) => ({ namespace: "skill", action: "read", gate: "read" as const, flags: { name } });
  const through = async (skills: readonly InstalledSkill[], off: readonly string[], name: string) => {
    const gate: CommandGate = guideGate(
      async () => ({ skills, off }),
      async () => Refused,
    );
    return await gate(read(name), new AbortController().signal);
  };

  it("lets a read of a built-in guide by, by its id and by an alias", async () => {
    expect(await through([], [], "hotel-booking")).toBeUndefined();
    expect(await through([], [], "restaurant-reservations")).toBeUndefined();
  });

  it("sends a read of an off built-in to the inner gate, which the read then answers not_found", async () => {
    expect(await through([], ["hotel-booking"], "hotel-booking")).toBe(Refused);
  });

  it("sends a read of a built-in an installed skill replaces to the inner gate, where an outside one marks the run", async () => {
    expect(await through([mine("hotel-booking", "url")], [], "hotel-booking")).toBe(Refused);
  });
});
