// A restart with a record of a Chrome that went, in workerd: the constructor restores what the object kept, and no stored record may stop it
// starting (a throw there fails every request, and the record that caused it could never be cleared).

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, expect, it, vi } from "vitest";
import { BrowserTasks } from "./box/browser-tasks.ts";
import { MacLink } from "./box/mac-link.ts";
import { BoxThumbs } from "./box/thumbs.ts";
import { syloStub } from "./sylo.ts";
import { anyName, restart } from "./test-package.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

/** An object that kept `record` under the Chrome-gone key (none for undefined), ended as a deploy does, and asked again: its answer, once it started. */
async function answerAfterRestart(record: unknown): Promise<string> {
  const name = anyName();
  await runInDurableObject(syloStub(env, name), (_instance, state) => {
    if (record !== undefined) {
      state.storage.kv.put("box.chrome.gone", record);
    }
  });
  await restart(syloStub(env, name));
  // (a stub of an ended instance fails its calls, so the object is asked through a new one)
  return runInDurableObject(syloStub(env, name), () => "up");
}

it("starts again after a restart while a task's Chrome is recorded as gone", async () => {
  // On the constructor that read the views before they were built, this threw "Cannot read properties of undefined (reading 'awayFor')".
  await expect(answerAfterRestart({ "run-1": Date.now() - 60_000 })).resolves.toBe("up");
});

it("starts again over a Chrome-gone record that is not what it should be", async () => {
  for (const record of ["nonsense", 7, ["run-1"], { "run-1": "soon", "run-2": null, "run-3": Number.NaN }]) {
    await expect(answerAfterRestart(record)).resolves.toBe("up");
  }
});

it("starts again however a step of the restore fails, and still runs the others", async () => {
  const graces = vi.spyOn(BrowserTasks.prototype, "resumeGraces").mockImplementation(() => {
    throw new Error("graces");
  });
  const hosts = vi.spyOn(MacLink.prototype, "connectedSince").mockImplementation(() => {
    throw new Error("hosts");
  });
  // (thumbs exist only on a sealed object, so the test does not insist this step ran)
  vi.spyOn(BoxThumbs.prototype, "wake").mockImplementation(() => {
    throw new Error("thumbs");
  });
  await expect(answerAfterRestart(undefined)).resolves.toBe("up");
  expect(graces).toHaveBeenCalled();
  expect(hosts).toHaveBeenCalled();
});
