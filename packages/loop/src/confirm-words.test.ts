// biome-ignore-all lint/security/noSecrets: sentences in other languages, read as high-entropy strings.
import { describe, expect, test } from "vitest";
import { editedText, receiptText, removalText } from "./code-reply.ts";
import { confirmWordsFor } from "./confirm-words.ts";
import type { OwnActReceipt } from "./intake.ts";

const ZONE = "America/Los_Angeles";
// Tuesday 17 November 2026, 09:00 in Los Angeles
const TUE_9AM = Date.UTC(2026, 10, 17, 17, 0);
const base = { outcome: "ran", line: "x" } as const;
const remind: OwnActReceipt = { ...base, kind: "remind", text: "drink water", at: TUE_9AM, zone: ZONE };

describe("a code-written confirmation in the person's language", () => {
  test("Korean says a set reminder, with the date through Intl", () => {
    expect(receiptText(remind, ZONE, "ko")).toBe('11월 17일 화요일 오전 9시에 미리 알림을 설정했어요: "drink water".');
    expect(receiptText({ ...remind, outcome: "already" }, ZONE, "ko-KR")).toContain("이미 있는 미리 알림이에요");
    expect(receiptText({ ...remind, zone: "Europe/London" }, ZONE, "ko")).toContain("(Europe/London)");
  });

  test("Spanish says a set reminder, a to-do and a note", () => {
    expect(receiptText(remind, ZONE, "es-MX")).toBe('Recordatorio programado para el martes 17 de noviembre a las 9:00: "drink water".');
    expect(receiptText({ ...base, kind: "todo", text: "milk" }, ZONE, "es")).toBe('Añadido a tu lista: "milk".');
    expect(receiptText({ ...base, kind: "note", note: 4 }, ZONE, "es")).toBe("Guardado.");
  });

  test("Korean says a to-do, a note, a refusal, a removal and a change", () => {
    expect(receiptText({ ...base, kind: "todo", text: "milk" }, ZONE, "ko")).toBe('목록에 추가했어요: "milk".');
    expect(receiptText({ ...base, kind: "note", note: 4, private: true }, ZONE, "ko")).toBe("저장했어요. 비공개로 유지돼요.");
    expect(receiptText({ ...base, kind: "remind", outcome: "refused", code: "time_passed", text: "x" }, ZONE, "ko")).toContain("설정하지 못했어요");
    expect(removalText({ what: "remind", state: "removed", rows: [{ text: "drink water" }] }, ZONE, "es")).toBe('Recordatorio cancelado: "drink water".');
    expect(editedText({ what: "todo", state: "done", rows: [{ text: "milk" }] }, ZONE, "ko")).toBe('목록 항목을 이렇게 바꿨어요: "milk".');
  });

  test("English is unchanged for none, English and a language that has no table (the default mode gives none)", () => {
    const english = 'Reminder set for Tuesday 17 November at 9 am: "drink water".';
    expect(receiptText(remind, ZONE)).toBe(english);
    expect(receiptText(remind, ZONE, undefined)).toBe(english);
    expect(receiptText(remind, ZONE, "en-US")).toBe(english);
    expect(receiptText(remind, ZONE, "fr")).toBe(english);
    expect(receiptText({ ...base, kind: "todo", text: "milk" }, ZONE, "de")).toBe('Added to your list: "milk".');
    expect(confirmWordsFor(undefined)).toBeUndefined();
    expect(confirmWordsFor("en")).toBeUndefined();
  });

  // Breaks if a reminder set against something they told their Sylo is confirmed with no word of it, or the line is reworded.
  test("a reminder set or moved says the line of theirs it goes against, whole, in each language", () => {
    const against = { ...remind, against: 'Never "before" 9am.' };
    const set = 'Reminder set for Tuesday 17 November at 9 am: "drink water".';
    expect(receiptText(against, ZONE)).toBe(`${set} I have this from you: "Never 'before' 9am". Say another time and I'll move it.`);
    expect(receiptText(against, ZONE, "es")).toBe(
      `Recordatorio programado para el martes 17 de noviembre a las 9:00: "drink water". Tengo esto de ti: "Never 'before' 9am". Dime otra hora y lo muevo.`,
    );
    expect(receiptText(against, ZONE, "ko")).toBe(
      `11월 17일 화요일 오전 9시에 미리 알림을 설정했어요: "drink water". 이렇게 알고 있어요: "Never 'before' 9am". 다른 시간을 말씀해 주시면 옮길게요.`,
    );
    const moved = { what: "remind", state: "done", rows: [{ text: "drink water", at: TUE_9AM, zone: ZONE, against: "Never before 9am" }] } as const;
    expect(editedText(moved, ZONE)).toBe(
      'Moved your reminder "drink water" to Tuesday 17 November at 9 am. I have this from you: "Never before 9am". Say another time and I\'ll move it.',
    );
    expect(editedText(moved, ZONE, "es")).toContain('Tengo esto de ti: "Never before 9am".');
  });

  test("one that is there already says nothing of it", () => {
    expect(receiptText({ ...remind, outcome: "already", against: "Never before 9am" }, ZONE)).not.toContain("from you");
  });

  test("tables are built per call, not shared", () => {
    expect(confirmWordsFor("ko")).not.toBe(confirmWordsFor("ko"));
  });
});

describe("the which-one and ask-all questions", () => {
  const rows = [
    { text: "call Sam", at: TUE_9AM, zone: ZONE },
    { text: "pay rent", at: TUE_9AM, zone: ZONE },
  ];
  test("are said in the language, and in English as before", () => {
    const which = { what: "remind", state: "which", rows } as const;
    expect(removalText(which, ZONE, "es")).toBe(
      "¿A qué recordatorio te refieres?\n1. martes 17 de noviembre, 9:00: call Sam\n2. martes 17 de noviembre, 9:00: pay rent\nResponde con su número, o di todos para quitarlos todos.",
    );
    expect(removalText(which, ZONE, "ko")).toContain("번호로 답하시거나");
    expect(removalText(which, ZONE)).toBe(
      "Which reminder do you mean?\n1. Tuesday 17 November, 9 am: call Sam\n2. Tuesday 17 November, 9 am: pay rent\nReply with its number, or say all to take every one off.",
    );
    expect(removalText({ what: "remind", state: "all", rows }, ZONE, "es")).toBe("¿Cancelar los 2 recordatorios?");
    expect(removalText({ what: "remind", state: "all", rows }, ZONE)).toBe("Cancel all 2 reminders?");
    expect(removalText({ what: "note", state: "none", rows: [] }, ZONE, "ko")).toBe("메모가 없어요.");
    expect(editedText({ what: "todo", state: "which", rows: [{ text: "milk" }] }, ZONE, "es")).toContain("Aún no se ha cambiado nada");
  });
});
