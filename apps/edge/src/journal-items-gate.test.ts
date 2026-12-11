// The Journal pass in lab runs when it is due or asked, never on every alarm of the object: a pass can read a whole day, thousands of rows, and the
// object's alarm comes every few seconds for other desks. A day with no try left is not read at all.
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecordReader } from "./journal-items-record.ts";
import { type Asked, afterClose, DAY, MIN, said, summaryAnswer, withRig } from "./journal-items-rig.ts";

vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));

/** A model whose day pass never answers, so the day stays owed and each try fails. */
const silent = (call: Asked) => (call.kind === "day" ? undefined : summaryAnswer);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the Journal pass in lab", () => {
  it("reads a day once over ten alarms a minute apart that it was not due for", async () => {
    await withRig("gate-alarms", silent, async (rig) => {
      await said(rig, "plan the trip");
      rig.clock.at = afterClose(DAY);
      const reads = vi.spyOn(RecordReader.prototype, "dayRecord");
      for (let n = 0; n < 10; n += 1) {
        await rig.desk.alarm();
        rig.clock.at += MIN;
      }
      expect(reads).toHaveBeenCalledTimes(1);
    });
  });

  it("does not read a day whose tries are spent, at the times it is due", async () => {
    await withRig("gate-spent", silent, async (rig) => {
      await said(rig, "plan the trip");
      rig.clock.at = afterClose(DAY);
      const reads = vi.spyOn(RecordReader.prototype, "dayRecord");
      for (let n = 0; n < 6; n += 1) {
        await rig.desk.alarm();
        rig.clock.at += 11 * MIN;
      }
      // three tries a local day, each one read; none after
      expect(rig.asked.filter((call) => call.kind === "day")).toHaveLength(3);
      expect(reads).toHaveBeenCalledTimes(3);
    });
  });

  it("starts one pass for five Journal opens within a minute", async () => {
    await withRig("gate-opened", silent, async (rig) => {
      await said(rig, "plan the trip");
      rig.clock.at = afterClose(DAY);
      const reads = vi.spyOn(RecordReader.prototype, "dayRecord");
      for (let n = 0; n < 5; n += 1) {
        rig.desk.opened();
        await rig.settled();
        rig.clock.at += 10_000;
      }
      expect(reads).toHaveBeenCalledTimes(1);
    });
  });
});
