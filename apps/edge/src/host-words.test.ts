// The two sentences a host says that the edge reads (`HOST_WORDS`): the edge matches the host's English, so each host's own source is read here and this fails when either
// stops saying them as the edge reads them. Both hosts say both: the code host's op table (`code-host/src/ops.rs`) and the app's hands (`hands/exec.rs`).
import { describe, expect, it } from "vitest";
import codeHost from "../../desktop/src-tauri/code-host/src/ops.rs?raw";
import hands from "../../desktop/src-tauri/src/hands/exec.rs?raw";
import { HOST_WORDS } from "./remote.ts";

describe("the sentences a host says that the edge reads", () => {
  for (const [name, source] of [
    ["code-host/src/ops.rs", codeHost],
    ["hands/exec.rs", hands],
  ] as const) {
    it(`${name} says an interrupt of a run that was not in a turn sent nothing`, () => {
      expect(source).toContain(`format!("The run {id} ${HOST_WORDS.notWorking.words}.\\n")`);
    });

    it(`${name} says a stop of a run that was not running stopped nothing`, () => {
      expect(source).toContain(`format!("The run {id} ${HOST_WORDS.notRunning.words}.\\n")`);
    });
  }

  it("reads each sentence as a host builds it for a run id, and nothing else a host says", () => {
    expect(`The run r0123 ${HOST_WORDS.notWorking.words}.\n`).toMatch(HOST_WORDS.notWorking.read);
    expect(`The run r0123 ${HOST_WORDS.notRunning.words}.\n`).toMatch(HOST_WORDS.notRunning.read);
    expect("Stopped run r0123.\n").not.toMatch(HOST_WORDS.notRunning.read);
    expect("Ended the turn of the run r0123; its input stays open.\n").not.toMatch(HOST_WORDS.notWorking.read);
  });
});
