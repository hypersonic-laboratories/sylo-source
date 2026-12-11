import { describe, expect, it } from "vitest";
import { browserStart, startAhead, startsBrowserTask } from "./pre-start.ts";

describe("a command line that starts a browser task, as far as it has been written", () => {
  it("is known from its flags before its brief is written, and never from a word still arriving", () => {
    expect(startsBrowserTask("sylo task start --browser ")).toBe(true);
    expect(startsBrowserTask('sylo task start --browser --title "Booking a table')).toBe(true);
    expect(startsBrowserTask("sylo task start --emoji x --open ")).toBe(true);
    expect(startsBrowserTask("sylo task start --browser")).toBe(false);
    expect(startsBrowserTask("sylo task start --brow")).toBe(false);
    expect(startsBrowserTask("sylo task sta")).toBe(false);
  });

  it("is not a task in another browser, another command, or a flag inside a quote", () => {
    expect(startsBrowserTask("sylo task start --browser --in chrome ")).toBe(false);
    expect(startsBrowserTask("sylo task start --in chrome --browser ")).toBe(false);
    expect(startsBrowserTask("sylo task start --browser --in=chrome ")).toBe(false);
    expect(startsBrowserTask('sylo task start --brief "use the --browser flag" ')).toBe(false);
    expect(startsBrowserTask("sylo task list --browser ")).toBe(false);
    expect(startsBrowserTask("sylo web read --browser ")).toBe(false);
    expect(startsBrowserTask("task start --browser ")).toBe(false);
    expect(startsBrowserTask("")).toBe(false);
  });
});

describe("what a line says before it is whole", () => {
  it("is decided once its head or its browser flag has arrived, and pending until then", () => {
    expect(browserStart("sylo ta")).toBe("pending");
    expect(browserStart("sylo task start --title x ")).toBe("pending");
    expect(browserStart("sylo time now ")).toBe("no");
    expect(browserStart("sylo task start --browser ")).toBe("yes");
  });

  it("starts the box for a browser task only when the person's tasks go to the cloud, and says when it has heard enough", () => {
    let started = 0;
    const expect_ = (): void => {
      started += 1;
    };
    expect(startAhead("sylo task start --browser ", true, expect_)).toBe(true);
    expect(started).toBe(1);
    expect(startAhead("sylo task start --title x ", true, expect_)).toBe(false);
    expect(startAhead("sylo time now ", true, expect_)).toBe(true);
    expect(started).toBe(1);
    // Their own Chrome is the default: no box for any command, and no more reading of it.
    expect(startAhead("sylo task start --browser ", false, expect_)).toBe(true);
    expect(started).toBe(1);
  });
});
