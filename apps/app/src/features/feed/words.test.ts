import { FEED_DEFAULT_BRIEF, FEED_WHY_DAY, FEED_WHY_LOCAL, feedWhyNotes } from "@sylo/protocol/client/feed";
import { afterEach, describe, expect, it } from "vitest";

import { setLocale } from "@/i18n";
import { bodyLines, briefShown, whyText } from "./words";

afterEach(() => setLocale("en"));

describe("the words the feed writes itself, drawn in the app's language", () => {
  it("draw the three fallback reasons in Korean and Spanish, and the subject of one from the notes as it is", () => {
    setLocale("ko");
    expect(whyText(FEED_WHY_LOCAL)).toBe("지금 있는 곳에서 벌어지는 일이라 골랐어요.");
    expect(whyText(FEED_WHY_DAY)).toBe("오늘 일어나는 소식으로 피드를 채우려고 골랐어요.");
    expect(whyText(feedWhyNotes("Example FC"))).toBe("메모에 담긴 Example FC 때문에 골랐어요.");
    setLocale("es");
    expect(whyText(FEED_WHY_LOCAL)).toBe("Elegí esto porque está pasando donde estás.");
    expect(whyText(feedWhyNotes("Example FC"))).toBe("Elegí esto porque Example FC está en tus notas.");
  });

  it("leave English as it is, and any reason the model wrote", () => {
    expect(whyText(FEED_WHY_LOCAL)).toBe(FEED_WHY_LOCAL);
    setLocale("ko");
    expect(whyText("I picked this because you follow Example FC.")).toBe("I picked this because you follow Example FC.");
    expect(whyText("지금 있는 곳에서 벌어지는 일이라 골랐어요.")).toBe("지금 있는 곳에서 벌어지는 일이라 골랐어요.");
  });

  it("draw the starting brief in the app's language, and the person's own words never changed", () => {
    setLocale("ko");
    expect(briefShown(FEED_DEFAULT_BRIEF, false)).toBe("나에게 유용한 국내외 뉴스와 관심 분야");
    expect(briefShown(FEED_DEFAULT_BRIEF, true)).toBe(FEED_DEFAULT_BRIEF);
    expect(briefShown("Football and wine", false)).toBe("Football and wine");
    expect(briefShown(undefined, false)).toBeUndefined();
  });
});

describe("bodyLines", () => {
  it("sets a body that is a line a mail apart, one paragraph each, and drops empty lines", () => {
    expect(
      bodyLines(
        "Rhea Patel, someone writing to you: Dinner?\nCity Power (b@x.example.com), money: Bill due\n\nAnd 4 more emails arrived that aren't listed here. They're still in Gmail.",
      ),
    ).toEqual([
      "Rhea Patel, someone writing to you: Dinner?",
      "City Power (b@x.example.com), money: Bill due",
      "And 4 more emails arrived that aren't listed here. They're still in Gmail.",
    ]);
  });

  it("leaves a written post of one line as one", () => {
    expect(bodyLines("Two operators added overnight services this month.")).toEqual(["Two operators added overnight services this month."]);
    expect(bodyLines("")).toEqual([""]);
  });
});
