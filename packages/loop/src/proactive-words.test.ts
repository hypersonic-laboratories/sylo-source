// biome-ignore-all lint/security/noSecrets: Korean and Spanish words of the page, not secrets.
import { describe, expect, test } from "vitest";
import { planOf, planText } from "./day-plan.ts";
import type { Reads, Source } from "./look-reads.ts";
import { briefOf } from "./morning-brief.ts";
import { lookWords, voiceOf } from "./proactive-words.ts";
import { composeLook, EMPTY_RAISED, type LocalNow } from "./routine-raised.ts";

const DAY = {
  date: "2026-11-16",
  events: [{ at: "09:00", to: "10:00", title: "Standup" }, { at: "09:30", to: "10:30", title: "Review" }, { title: "Holiday" }],
  tasks: [{ key: "a", text: "Pay rent", src: ["x"] }],
  weather: "12 and dry",
};
const WEEK = { for: "week", date: "2026-11-16", days: [{ day: "2026-11-16", events: [{ at: "10:00", title: "Dentist" }] }] };
const page = (raw: unknown, language?: string): string => {
  const plan = planOf(raw);
  if (plan === undefined) {
    throw new Error("no plan");
  }
  return planText(plan, { free: false, language });
};

describe("the plan in the person's language", () => {
  test("ko day", () => {
    const text = page(DAY, "ko");
    expect(text).toContain("**11월 16일 월요일**");
    expect(text).toContain('Stat("오늘 일정", "일정 3개", "09:30에 두 일정이 겹쳐요")');
    expect(text).toContain('Step("종일", "Holiday")');
    expect(text).toContain('Step("09:00~10:00", "Standup", "겹치는 일정: Review")');
    expect(text).toContain('Stat("날씨", "12 and dry")');
    expect(text).toContain("미리 알려요");
    expect(text).not.toMatch(/On today|Heads up|All day/u);
  });
  test("es day", () => {
    const text = page(DAY, "es");
    expect(text).toContain("**lunes 16 nov**");
    expect(text).toContain('Stat("Hoy", "3 eventos", "Dos eventos chocan a las 09:30")');
    expect(text).toContain('Step("Todo el día", "Holiday")');
    expect(text).toContain('Step("09:00 a 10:00", "Standup", "Choca con Review")');
    expect(text).toContain("Standup y Review chocan a las 09:30");
  });
  test("ko and es week", () => {
    expect(page(WEEK, "ko")).toContain("**11월 16일 주**");
    expect(page(WEEK, "ko")).toContain('["요일", "일정", "미리 알려요"]');
    expect(page(WEEK, "ko")).toContain('["16일 (월)", "일정 1개: Dentist"');
    expect(page(WEEK, "es")).toContain("**Semana del 16 nov**");
    expect(page(WEEK, "es")).toContain('["lun 16", "1 evento: Dentist"');
    expect(page(WEEK, "es")).toContain('Stat("Día libre", "mar", "nada programado")');
  });
  test("English and no language are unchanged", () => {
    for (const language of [undefined, "en", "zz", "fr"]) {
      const text = page(DAY, language);
      expect(text).toContain("**Monday 16 Nov**");
      expect(text).toContain('Stat("On today", "3 events", "Two overlap at 09:30")');
      expect(text).toContain('Step("09:00 to 10:00", "Standup", "Overlaps Review")');
    }
    expect(page(WEEK, undefined)).toContain("**Week of 16 Nov**");
    expect(voiceOf("ko-KR")).toBe("ko");
    expect(voiceOf("es_MX")).toBe("es");
  });
});

describe("a Heads-up and a brief slot in the person's language", () => {
  const Morning: LocalNow = { date: "2026-11-16", minutes: 450 };
  const note: Source = { id: "n-1", kind: "note", text: "Dentist at 4", body: "Dentist at 4" };
  const todo: Source = { id: "t-1", kind: "todo", text: "Buy stamps" };
  const reads: Reads = { get: (id) => [note, todo].find((each) => each.id === id), all: () => [note, todo] };
  const run = (language: string | undefined, changed: string[], isPage = false, extra: object = {}) =>
    composeLook(undefined, EMPTY_RAISED, Morning, reads, [], {
      changedIsNews: true,
      changed,
      page: isPage,
      ...(language === undefined ? {} : { language }),
      ...extra,
    });

  test("changed entries and the lead-in", () => {
    expect(run(undefined, ["n-1"]).text).toBe("Since my last message you changed this:\nYour note: Dentist at 4");
    expect(run("ko", ["n-1"]).text).toBe("지난 메시지 이후에 이걸 바꾸셨어요:\n내 메모: Dentist at 4");
    expect(run("es", ["n-1", "t-1"]).text).toBe("Desde mi último mensaje cambiaste esto:\n- Tu nota: Dentist at 4\n- Tu pendiente: Buy stamps");
    expect(run("en", ["t-1"]).text).toBe("Since my last message you changed this:\nYour to-do: Buy stamps");
  });
  test("the no-weather text", () => {
    const slot = { page: true, period: "week" as const };
    expect(run(undefined, [], true, { ...slot, noWeather: "place" }).text).toBe("Your week ahead.\nAdd where you live for weather.");
    expect(run("ko", [], true, { ...slot, noWeather: "place" }).text).toBe("이번 주 일정이에요.\n날씨를 보려면 사는 곳을 알려 주세요.");
    expect(run("es", [], true, { page: true, period: "day", noWeather: "forecast" }).text).toBe("Tu día, 2026-11-16.\nEl clima no está disponible ahora.");
    expect(lookWords(undefined).headMonth).toBe("Your month ahead.");
  });
  test("the weather card's hours and month summary", () => {
    const forecast = {
      place: "Seoul",
      unit: "C" as const,
      now: { hour: 9, code: 0, gust: 0, temp: 10, night: false, date: "2026-11-16" },
      hours: [
        { hour: 9, temp: 10, code: 0, precip: 0 },
        { hour: 15, temp: 12, code: 0, precip: 0 },
      ],
      days: [{ date: "2026-11-16", code: 0, gust: 0, high: 14, low: 6, precip: 0 }],
    };
    const card = (language?: string) => JSON.stringify(briefOf("day", { date: "2026-11-16" }, forecast as never, undefined, () => undefined, language));
    expect(card()).toContain('"time":"Now"');
    expect(card()).toContain('"time":"3 pm"');
    expect(card("ko")).toContain('"time":"지금"');
    expect(card("ko")).toContain('"time":"오후 3시"');
    expect(card("es")).toContain('"time":"3 p. m."');
    const month = (language?: string) => JSON.stringify(briefOf("month", { date: "2026-11-16" }, forecast as never, undefined, () => undefined, language));
    expect(month()).toContain("Today: 6 to 14°C, dry");
    expect(month("ko")).toContain("오늘: 6~14°C, 비 소식 없어요");
    expect(month("es")).toContain("Hoy: 6 a 14°C, sin lluvia");
  });
});
