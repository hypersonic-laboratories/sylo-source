// What the full view's header says of a real browser task that is open: its own state, never whether the turn that began it is still going.
import { describe, expect, it } from "vitest";

import { thisScreen } from "../../../../core/browser/screen";
import type { AssistantItem } from "../../store";
import { needsWhat, openStatus, waitsForBrowser, waitsForPerson } from "./status";

const turn = (runState?: "running" | "waiting", held: boolean | string = false, queued = false): AssistantItem =>
  ({
    kind: "assistant",
    id: "browser-task:run-2",
    phase: "done",
    completedAt: null,
    browser: {
      session: { id: "run-2", site: { domain: "example.com" }, title: "More searching", url: "example.com" },
      at: 1,
      run: "run-2",
      ...(runState ? { runState } : {}),
      ...(held ? { control: typeof held === "string" ? { since: 2, by: held } : { since: 2 } } : {}),
      ...(queued ? { queued: true as const } : {}),
    },
  }) as AssistantItem;

describe("what the full view says of an open task", () => {
  it("says working while the task runs, though the chat's turn that began it is long over", () => {
    expect(openStatus(turn("running"), false)).toBe("Working");
  });

  it("says working for a follow-up on the same browser, which is a task running again", () => {
    expect(openStatus(turn("running"), false)).not.toBe("Completed");
  });

  it("says it waits for the person when it asked them or waits on them, and plainly only when it is in line for a browser", () => {
    expect(openStatus(turn("waiting"), true)).toBe("Waiting for you");
    expect(openStatus(turn("waiting"), false)).toBe("Waiting for you");
    expect(openStatus(turn("waiting", false, true), false)).toBe("Waiting");
  });

  it("says the person has control while your Sylo says they hold it, even with this view not driving it, as the task's row does", () => {
    expect(openStatus(turn("waiting", true), false)).toBe("You have control");
    expect(openStatus(turn("waiting", true), true)).toBe("You have control");
  });

  it("says another screen holds it when the run names one, and the person has control when it names this one", () => {
    expect(openStatus(turn("waiting", "BBBBBBBBBBBBBBBBBBBBBB"), false)).toBe("Held on another screen");
    expect(openStatus(turn("waiting", thisScreen()), false)).toBe("You have control");
  });

  it("says working before the task's state is known", () => {
    expect(openStatus(turn(), false)).toBe("Working");
    expect(openStatus(undefined, false)).toBe("Working");
  });
});

describe("whether a task waits for a browser", () => {
  it("does only when its own explicit wait for a browser says so (queued), and nothing is asked of the person", () => {
    expect(waitsForBrowser(turn("waiting", false, true), false, undefined)).toBe(true);
    expect(waitsForBrowser(turn("running"), false, undefined)).toBe(false);
    expect(waitsForBrowser(turn("waiting", false, true), true, undefined)).toBe(false);
  });

  it("does not for a task that is waiting on the person's answer, which has no browser to wait for", () => {
    // waiting with no explicit wait for a browser: it was read as queued before, and its stage spun on "Waiting for the browser…" for good
    expect(waitsForBrowser(turn("waiting"), false, undefined)).toBe(false);
  });

  it("does not while the person holds its browser, which it waits to be handed back", () => {
    expect(waitsForBrowser(turn("waiting", true, true), false, undefined)).toBe(false);
  });

  it("reads a screen with no row from the run book's wait for a browser, and from nothing else about the run", () => {
    expect(waitsForBrowser(undefined, false, { state: "waiting", label: "Waiting for the browser" })).toBe(true);
    expect(waitsForBrowser(undefined, false, { state: "waiting", label: "Waiting for the browser", open: true })).toBe(false);
    expect(waitsForBrowser(undefined, false, { state: "waiting", label: "Waiting for other tasks" })).toBe(true);
    expect(waitsForBrowser(undefined, false, { state: "waiting" })).toBe(false);
    expect(waitsForBrowser(undefined, false, { state: "waiting", label: "Which size do you want?" })).toBe(false);
    expect(waitsForBrowser(undefined, false, undefined)).toBe(false);
  });
});

describe("whether a task waits on the person", () => {
  it("does when it is waiting and not in line for a browser, or when they were asked", () => {
    expect(waitsForPerson(turn("waiting"), false, undefined)).toBe(true);
    expect(waitsForPerson(turn("running"), true, undefined)).toBe(true);
    expect(waitsForPerson(undefined, false, { state: "waiting", label: "Which size do you want?" })).toBe(true);
    expect(waitsForPerson(undefined, true, undefined)).toBe(true);
  });

  it("does not while it works, is in line for a browser, is in their hands, or has closed", () => {
    expect(waitsForPerson(turn("running"), false, undefined)).toBe(false);
    expect(waitsForPerson(turn("waiting", false, true), false, undefined)).toBe(false);
    expect(waitsForPerson(turn("waiting", true), false, undefined)).toBe(false);
    expect(waitsForPerson(undefined, false, { state: "waiting", label: "Waiting for the browser" })).toBe(false);
    expect(waitsForPerson(undefined, false, { state: "waiting", label: "Waiting for other tasks" })).toBe(false);
    expect(waitsForPerson(undefined, false, { state: "running" })).toBe(false);
  });
});

describe("what a task that waits on the person needs of them", () => {
  it("is the hand-over's reason, else a sign-in's purpose, else the label the task carries, else nothing", () => {
    expect(needsWhat({ handoff: { reason: "united.com needs you to sign in." } }, undefined)).toBe("united.com needs you to sign in.");
    expect(needsWhat({ signin: { purpose: "check your refund" } }, undefined)).toBe("Sign in to check your refund.");
    expect(needsWhat({}, { state: "waiting", label: "Which size do you want?" })).toBe("Which size do you want?");
    // the question the task asked is what it needs, ahead of its label
    expect(needsWhat({}, { state: "waiting", label: "Waiting", question: "Do you want me to sign back in on **substack.com**?" })).toBe(
      "Do you want me to sign back in on substack.com?",
    );
    expect(needsWhat({ handoff: { reason: "  " } }, { state: "waiting" })).toBeUndefined();
    expect(needsWhat({}, undefined)).toBeUndefined();
  });
});
