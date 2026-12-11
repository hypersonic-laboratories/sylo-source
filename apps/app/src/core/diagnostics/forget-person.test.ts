// A session ending takes the words out of the diagnostic log and turns the switch that let them in off.
import { describe, expect, it } from "vitest";
import { appLog } from "./app-log.ts";
import { detailSetting } from "./detail-setting.ts";
import { forgetPersonsDetail } from "./forget-person.ts";

describe("forgetPersonsDetail", () => {
  it("strips the detail from every entry kept, and turns Include error text off for the next person", () => {
    detailSetting.set(true);
    appLog.setDetail(true);
    appLog.record("error.reported", { site: "app.render" }, "Something went wrong for the first person");
    appLog.record("nav", { route: "chat" });
    expect(appLog.getSnapshot().some((entry) => entry.detail !== undefined)).toBe(true);

    forgetPersonsDetail();

    expect(detailSetting.get()).toBe(false);
    expect(appLog.getSnapshot().some((entry) => entry.detail !== undefined)).toBe(false);
    appLog.record("error.reported", { site: "app.render" }, "words of the next person");
    expect(appLog.getSnapshot().some((entry) => entry.detail !== undefined)).toBe(false);
  });

  it("leaves the log clean even when the switch was already off", () => {
    appLog.setDetail(true);
    appLog.record("error.reported", { site: "app.render" }, "words");
    forgetPersonsDetail();
    expect(appLog.getSnapshot().some((entry) => entry.detail !== undefined)).toBe(false);
  });
});
