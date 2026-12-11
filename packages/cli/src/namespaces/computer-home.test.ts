// `sylo computer` over a home kept between the computer's starts (the commands spec, rules 123 and 126): the first line says ~/Sylo came
// back where it did, a home over the size a backup keeps is said, and a call that waited for the restore in vain fails in words of its own.
import { describe, expect, test } from "vitest";
import { type Computer, ComputerRefused, type ComputerRun } from "../context.ts";
import { OUTPUT_LINE } from "./computer.ts";
import { session } from "./session.fixture.ts";

const encoder = new TextEncoder();

function computerRunning(run: Partial<ComputerRun> = {}, refuse?: ComputerRefused): Computer {
  const fail = async (): Promise<never> => {
    throw refuse ?? new ComputerRefused("unavailable");
  };
  return {
    run: async () => {
      if (refuse !== undefined) {
        throw refuse;
      }
      return { fresh: false, ms: 412, exitCode: 0, output: encoder.encode("5050\n"), ...run };
    },
    list: async () => (refuse === undefined ? { files: [], more: 0 } : fail()),
    put: fail,
    take: fail,
    start: fail,
    jobs: fail,
    stop: fail,
  };
}

describe("sylo computer over a home kept between starts", () => {
  test("says ~/Sylo came back when the computer had stopped and its home was restored", async () => {
    const computer = computerRunning({ fresh: true, restored: true });
    expect((await session({ computer }).run('sylo computer run --code "x"')).split("\n")).toEqual([
      "The computer had stopped since this task's last call; ~/Sylo came back as it was last kept.",
      "Ran python in 0.4 s: it exited with code 0.",
      OUTPUT_LINE,
      "  5050",
    ]);
  });

  test("keeps the fresh start's line when the home wasn't restored, and says nothing of a restore when the computer hadn't stopped", async () => {
    const fresh = computerRunning({ fresh: true, restored: false });
    expect((await session({ computer: fresh }).run('sylo computer run --code "x"')).split("\n")[0]).toBe(
      "The computer had stopped, so this is a fresh start: what was in ~/Sylo before is gone.",
    );
    const same = computerRunning({ fresh: false, restored: true });
    expect((await session({ computer: same }).run('sylo computer run --code "x"')).split("\n")[0]).toBe("Ran python in 0.4 s: it exited with code 0.");
  });

  test("says when the home is over what a backup keeps, after the first line", async () => {
    const computer = computerRunning({ fresh: true, restored: true, tooLarge: true });
    expect((await session({ computer }).run('sylo computer run --code "x"')).split("\n").slice(0, 3)).toEqual([
      "The computer had stopped since this task's last call; ~/Sylo came back as it was last kept.",
      "The computer's home folder is over the 8 GB it keeps, so its files won't be kept when it stops: delete what isn't needed.",
      "Ran python in 0.4 s: it exited with code 0.",
    ]);
  });

  test("fails both actions in fixed words when no device opens the home, or the restore is still going", async () => {
    const sealed =
      "error unavailable: The computer's files are sealed until one of the person's devices is online, so nothing was done.\nhint: Tell them to open the app on a device, then try again.";
    const restoring = "error unavailable: The computer is still bringing back its files, so nothing was done.\nhint: Try again in a minute.";
    for (const [reason, words] of [
      ["sealed", sealed],
      ["restoring", restoring],
    ] as const) {
      const computer = computerRunning({}, new ComputerRefused(reason));
      expect(await session({ computer }).run('sylo computer run --code "x"')).toBe(words);
      expect(await session({ computer }).run("sylo computer files")).toBe(words);
    }
  });
});
