import { declaredMachine } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it } from "vitest";
import { clientName } from "../chat/store.ts";
import { noteMachine, onMachine, thisMachineMark } from "./this-machine.ts";

describe("which computer a window says it runs on", () => {
  afterEach(() => noteMachine(undefined));

  it("says none until its Mac tells it, then says it in every hello after, in a name that fits and reads back", () => {
    expect(thisMachineMark()).toBe("");
    expect(declaredMachine(clientName())).toBeUndefined();
    noteMachine("aaaaaaaaaaaa_bbbbbbbbbb");
    expect(thisMachineMark()).toBe("+m.aaaaaaaaaaaa");
    expect(clientName().length).toBeLessThanOrEqual(64);
    expect(declaredMachine(clientName())).toBe("aaaaaaaaaaaa");
    expect(clientName().endsWith("+acts-first")).toBe(true);
  });

  it("tells the chat when it learns the computer, or a different one, and not for the same id again", () => {
    let told = 0;
    const stop = onMachine(() => told++);
    noteMachine("aaaaaaaaaaaa_bbbbbbbbbb");
    noteMachine("aaaaaaaaaaaa_bbbbbbbbbb");
    noteMachine("cccccccccccc_dddddddddd");
    stop();
    noteMachine(undefined);
    expect(told).toBe(2);
  });
});
