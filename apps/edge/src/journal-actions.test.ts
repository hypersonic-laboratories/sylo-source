import type { ApprovedAction } from "@sylo/cli/approval";
import { describe, expect, it } from "vitest";
import { failedReason, skipReason, transcendedDraft } from "./journal-actions.ts";
import { actionOutcome } from "./outcome-words.ts";

describe("why a routine's occurrence was skipped, in the journal", () => {
  it("says so when the person's own model was not answering, and the week's Sparks as before", () => {
    expect(skipReason("own_model_down")).toBe("your own model wasn't answering");
    expect(skipReason("sparks_out")).toBe("this week's Sparks were used up");
    expect(skipReason("occurrence_spent")).toBe("it was cut off too often to finish today, so it will try again at its next time");
    expect(skipReason("failed")).toBe("something went wrong while it ran, so it will try again at its next time");
    expect(skipReason("budget_exhausted")).toBe("its permission was used up");
    // A hold on what the person has not read, and a release that would not open, are never silent.
    expect(skipReason("release_refused")).toBe(skipReason("failed"));
    expect(skipReason("some_code_nobody_wrote_words_for")).toBeUndefined();
    // An occurrence let go for coming too soon after the last is a line in the log, never an entry of the person's Activity.
    expect(skipReason("too_soon")).toBeUndefined();
  });
});

describe("why a task ended without its findings, in the journal", () => {
  it("says it got stuck for a browser task the watch stopped, whether it stood on a check or moved nothing", () => {
    expect(failedReason("stuck")).toBe("I got stuck");
    expect(failedReason("stalled")).toBe("I got stuck");
    expect(failedReason(undefined)).toBeUndefined();
  });
});

describe("what is told after of an action that went with no card at Transcendence (rule 72)", () => {
  const post: ApprovedAction = {
    kind: "app",
    connection: "conn-github",
    run: "turn-1",
    members: { app: "github", tool: "github.create_issue_comment", version: "20261023_00", fields: [{ name: "body", label: "Comment", value: "Done." }] },
  };
  const work = { origin: "turn", id: "turn-1", thread: "main" } as const;

  it("journals an app's post by what it posted and where, with no one it was shared with, in a turn and in a task", () => {
    expect(transcendedDraft(work, post, "UTC")).toEqual({ kind: "connector.shared", thread: "main", p: { what: "a comment on GitHub" } });
    const issue: ApprovedAction = { ...post, members: { ...post.members, tool: "github.create-issue" } };
    expect(transcendedDraft(work, issue, "UTC")).toMatchObject({ p: { what: "an issue on GitHub" } });
    const other: ApprovedAction = { ...post, members: { ...post.members, app: "example", tool: "example.sync" } };
    expect(transcendedDraft(work, other, "UTC")).toMatchObject({ p: { what: "an update on Example" } });
    expect(transcendedDraft({ ...work, origin: "run", id: "run-1" }, post, "UTC")).toMatchObject({ kind: "connector.shared", ref: { run: "run-1" } });
  });

  it("gives the outcome sweep an app's post too, so the person finds it among what Sylo did", () => {
    expect(actionOutcome(post, "UTC", true)?.title).toBeDefined();
    expect(actionOutcome(post, "UTC")).toBeUndefined();
  });
});
