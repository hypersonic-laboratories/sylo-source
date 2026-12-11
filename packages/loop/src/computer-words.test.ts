// What the loop says of the person's computers when one is a Windows PC or another computer: the steps, the line on their computers and the tasks
// waiting on one name it, a PC gets lab's line on how `sylo mac` works there, and a person with Macs alone (or none) reads every byte as before.
import { estimateTokens } from "@sylo/protocol/tokens";
import { describe, expect, it } from "vitest";
import {
  computerOf,
  PC_LINE,
  type PromptInput,
  type PromptMacs,
  promptParts,
  systemPrompt,
  VAULT_NOTE_ASIDE,
  VAULT_NOTE_LINE,
  vaultNoteLine,
} from "./prompt.ts";
import { stepFor } from "./steps.ts";

const NOW = Date.UTC(2026, 10, 17, 12, 0, 0);
const PC: PromptMacs = { linked: 1, online: 1, name: "Den PC", computers: [{ platform: "windows", online: true }] };
const PC_WITH_OBSIDIAN: PromptMacs = { ...PC, obsidian: true };
const LINUX: PromptMacs = { linked: 1, online: 1, computers: [{ platform: "linux", online: true }] };
const MAC: PromptMacs = { linked: 1, online: 1, name: "Bison", obsidian: true };

function devices(macs: PromptMacs | undefined, input: Partial<PromptInput> = {}): string | undefined {
  return promptParts({ index: undefined, now: NOW, tail: true, ...(macs === undefined ? {} : { macs }), ...input }).find((part) => part.name === "devices")
    ?.text;
}

describe("a step on the person's computer", () => {
  it("names a PC or a computer, and a Mac's step is as it was", () => {
    expect(stepFor("sylo mac click --app Notepad --x 1 --y 2", "turn", () => "PC")?.label).toBe("Clicking in an app on your PC");
    expect(stepFor("sylo mac look --app Notepad", "task", () => "PC")?.label).toBe("Looking at Notepad on your PC");
    expect(stepFor("sylo mac key --app Gedit --keys ctrl+s", "turn", () => "computer")?.label).toBe("Pressing keys on your computer");
    expect(stepFor("sylo mac look --app Notes")?.label).toBe("Looking at Notes on your Mac");
    expect(stepFor("sylo mac look --app Notes", "turn", () => "Mac")?.label).toBe("Looking at Notes on your Mac");
  });

  it("reads the person's computers only for a sylo mac step", () => {
    let read = 0;
    const computer = (): "PC" => {
      read += 1;
      return "PC";
    };
    expect(stepFor('sylo web search --query "milk"', "turn", computer)?.label).toBe("Searching the web for “milk”");
    expect(read).toBe(0);
  });
});

describe("the line on the person's computers", () => {
  it("is as it was for Macs alone, with or without lab's line for a PC", () => {
    expect(devices(MAC)).toBe(`Their Mac "Bison" is online. ${VAULT_NOTE_LINE}`);
    expect(devices(MAC)).toBe(`Their Mac "Bison" is online. ${VAULT_NOTE_LINE}`);
    expect(devices({ linked: 2, online: 0, offlineFor: 3 * 60_000 })).toBe("Their Macs are offline (last seen 3 minutes ago).");
    expect(devices(undefined)).toBeUndefined();
  });

  it("names a PC, offers its Obsidian vault while it lists Obsidian, and carries the PC line", () => {
    expect(devices(PC)).toBe(`Their PC "Den PC" is online. ${PC_LINE}`);
    expect(devices(PC_WITH_OBSIDIAN)).toBe(`Their PC "Den PC" is online. ${VAULT_NOTE_LINE} ${PC_LINE}`);
    expect(devices({ linked: 1, online: 0, computers: [{ platform: "windows", online: false }] })).toBe(`Their PC is offline. ${PC_LINE}`);
  });

  it("calls a Linux computer a computer and a Mac and a PC together their computers, the vault's line kept while one lists Obsidian", () => {
    expect(devices(LINUX)).toBe("Their computer is online.");
    const both: PromptMacs = {
      linked: 2,
      online: 2,
      computers: [
        { platform: "macos", online: true },
        { platform: "windows", online: true },
      ],
      obsidian: true,
    };
    expect(devices(both)).toBe(`2 of their computers are online: sylo mac use chooses one. ${VAULT_NOTE_LINE} ${PC_LINE}`);
  });

  it("never enters the cached prompt: a person with a PC gets the same prompt as one with a Mac or none", () => {
    const lab = { index: undefined, now: NOW, tail: true } as const;
    const none = systemPrompt(lab);
    expect(systemPrompt({ ...lab, macs: MAC })).toBe(none);
    expect(systemPrompt({ ...lab, macs: PC })).toBe(none);
  });

  // 60 until the line also said where a PC's files actions are found; it is outside the cached prompt.
  it("keeps lab's PC line to a few words", () => {
    expect(estimateTokens(PC_LINE)).toBeLessThanOrEqual(75);
  });
});

describe("the vault's aside", () => {
  it("follows a message about a note while a computer that lists Obsidian is online, a Mac or a PC", () => {
    expect(vaultNoteLine("add a note about milk", MAC)).toBe(VAULT_NOTE_ASIDE);
    expect(vaultNoteLine("add a note about milk", PC_WITH_OBSIDIAN)).toBe(VAULT_NOTE_ASIDE);
    expect(vaultNoteLine("add a note about milk", PC)).toBeUndefined();
    const { obsidian: _, ...macWithout } = MAC;
    expect(vaultNoteLine("add a note about milk", macWithout)).toBeUndefined();
    expect(devices(macWithout)).toBe('Their Mac "Bison" is online.');
  });
});

describe("the word for the person's computers", () => {
  it("is the online ones', else every linked one's, and a Mac's where none is said to be anything else", () => {
    expect(computerOf(undefined)).toBe("Mac");
    expect(computerOf(MAC)).toBe("Mac");
    expect(computerOf(PC)).toBe("PC");
    expect(
      computerOf({
        linked: 2,
        online: 1,
        computers: [
          { platform: "macos", online: false },
          { platform: "windows", online: true },
        ],
      }),
    ).toBe("PC");
    expect(
      computerOf({
        linked: 2,
        online: 0,
        computers: [
          { platform: "macos", online: false },
          { platform: "windows", online: false },
        ],
      }),
    ).toBe("computer");
  });

  it("is what a task waiting for a computer is said to wait for", () => {
    const tasks = [{ id: "r1", title: "Type the paragraph", waiting: true, waitsFor: "mac" as const }];
    const text = (macs: PromptMacs | undefined) =>
      promptParts({ index: undefined, now: NOW, tail: true, tasks, ...(macs === undefined ? {} : { macs }) }).find((part) => part.name === "tasks")?.text;
    expect(text(PC)).toContain("(waiting for their PC)");
    expect(text(MAC)).toContain("(waiting for their Mac)");
    expect(text(undefined)).toContain("(waiting for their Mac)");
  });
});

describe("lab's line for a PC", () => {
  it("teaches the front window and Control in place of Command", () => {
    expect(PC_LINE).toContain("bring the app to the front first with sylo mac open --app");
    expect(PC_LINE).toContain("press ctrl, not cmd");
  });

  it("points to sylo mac status for the files actions, which only a PC whose host lists them has", () => {
    expect(PC_LINE).toContain("with files where sylo mac status lists files-list");
    expect(PC_LINE).not.toContain("only in apps' windows");
  });
});
