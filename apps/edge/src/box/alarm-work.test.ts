import { describe, expect, it } from "vitest";
import { type BoxAlarmSteps, boxAlarmWork } from "./alarm-work.ts";

function steps(overrides: Partial<BoxAlarmSteps> = {}): { readonly steps: BoxAlarmSteps; readonly ran: string[]; readonly reported: unknown[] } {
  const ran: string[] = [];
  const reported: unknown[] = [];
  const step = (name: string) => async () => {
    ran.push(name);
  };
  return {
    ran,
    reported,
    steps: {
      box: step("box"),
      codeHost: step("codeHost"),
      home: step("home"),
      jobs: step("jobs"),
      handing: () => false,
      report: (error) => {
        reported.push(error);
      },
      ...overrides,
    },
  };
}

describe("the box's work in the alarm", () => {
  it("runs the box, the code host, the home and the jobs in turn", async () => {
    const { steps: all, ran } = steps();
    await boxAlarmWork(all);
    expect(ran).toEqual(["box", "codeHost", "home", "jobs"]);
  });

  it("looks at the jobs when the box's own step throws, and reports it", async () => {
    const boom = new Error("box down");
    const {
      steps: all,
      ran,
      reported,
    } = steps({
      box: async () => {
        throw boom;
      },
    });
    await boxAlarmWork(all);
    expect(ran).toEqual(["jobs"]);
    expect(reported).toEqual([boom]);
  });

  it("looks at the jobs when the code host's step throws", async () => {
    const {
      steps: all,
      ran,
      reported,
    } = steps({
      codeHost: async () => {
        throw new Error("host down");
      },
    });
    await boxAlarmWork(all);
    expect(ran).toEqual(["box", "jobs"]);
    expect(reported).toHaveLength(1);
  });

  it("reports a jobs step that throws, and rejects nothing", async () => {
    const { steps: all, reported } = steps({
      jobs: async () => {
        throw new Error("jobs");
      },
    });
    await expect(boxAlarmWork(all)).resolves.toBeUndefined();
    expect(reported).toHaveLength(1);
  });

  it("runs nothing once the object hands over", async () => {
    let handing = false;
    const { steps: all, ran } = steps({
      handing: () => handing,
      box: async () => {
        handing = true;
      },
    });
    await boxAlarmWork(all);
    expect(ran).toEqual([]);
    const again = steps({ handing: () => true });
    await boxAlarmWork(again.steps);
    expect(again.ran).toEqual([]);
  });
});
