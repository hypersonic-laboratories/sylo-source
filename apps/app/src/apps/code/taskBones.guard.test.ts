// A background task's page drew an empty panel in its body for about 2.5 s on Android before its rows: the transcript holds its empty state over the
// list while the first rows are laid out and placed, and the task page's empty state was nothing once rows had come. Now it is the chat's bones, from the first frame, and they
// are still the empty state when the rows arrive, so the hold has something to draw.
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { leavingStart, leavingStep } from "@/features/chat/leaving-step";
import { filePathOf } from "../../../test-support/file-path";

function read(relative: string): string {
  return ts.sys.readFile(filePathOf(new URL(relative, import.meta.url))) ?? "";
}

describe("a task page's body while its rows load", () => {
  const page = read("./TaskTranscript.tsx");

  it("draws the chat's bones from the first frame, for the read and for the rows' laying out, and never leaves its empty state undefined", () => {
    expect(page).toMatch(/import \{ ChatBones \} from "@\/features\/chat\/ChatBones";/);
    expect(page).toContain('<ChatBones delay={0} exit="cut" />');
    expect(page).toMatch(/const none =\s*items\.length === 0 && read\.phase !== "reading" \?/);
    expect(page).not.toMatch(/\) : undefined;\s*\n\s*return \(/);
    expect(page).not.toContain("Reading…");
    expect(page).toContain("empty={none}");
  });

  it("is held by the transcript for as long as the first rows are placed, the cover over the list while it lasts is the page's `empty`, so it must be defined then", () => {
    // rows arriving (0 to some) start the hold, whatever the empty state is; the cover over the list while it lasts is the `empty` the caller gave
    let state = leavingStart(false, true);
    state = leavingStep(state, true, false, true);
    expect(state.phase).toBe("holding");
    state = leavingStep(state, true, true, true);
    expect(state.phase).toBe("fading");
  });
});
