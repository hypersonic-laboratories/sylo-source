// An import's words in Korean and Spanish (import-status-text.ts): the done and forgotten statuses say the same as English in the person's language, English is
// unchanged for none and for a language with no words, and no line carries an em dash or calls the being an agent, assistant or bot.

import type { Extraction } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { importStatus, importTitle } from "./import-status.ts";
import { importLanguage, importText } from "./import-status-text.ts";

const skipped = { not_about_you: 0, instruction: 0, question: 0, chatter: 0 };
const done = (over: Record<string, unknown> = {}, past: Record<string, unknown> = {}): Extraction =>
  ({
    state: "done",
    chunks: 10,
    done: 10,
    facts: 0,
    same: 0,
    leftOut: 0,
    dropped: 0,
    skipped,
    history: { phase: "done", from: "2024-03-01", to: "2024-09-30", messages: 23, read: 23, ...past },
    ...over,
  }) as unknown as Extraction;
const said = (language: string | undefined, extraction: Extraction | undefined, brought: number | undefined, over = {}) =>
  importStatus({ state: "kept", from: "chatgpt", extraction, brought, thisYear: 2026, knownDay: "2025-11-08", language, ...over });

describe("an import's words in the person's language", () => {
  it("says a done import in Korean and Spanish, and in English for none, for English and for a language with no words", () => {
    const english = said(undefined, done(), 3);
    expect(english).toMatchObject({ title: "Imported your ChatGPT history", line: "3 new facts" });
    expect(said("en", done(), 3)).toEqual(english);
    expect(said("fr", done(), 3)).toEqual(english);
    expect(said("ko", done(), 3)).toMatchObject({ title: "ChatGPT 기록을 가져왔어요", line: "새 사실 3개", phase: "brought", count: 3 });
    expect(said("es", done(), 1)).toMatchObject({ title: "Importaste tu historial de ChatGPT", line: "1 dato nuevo", phase: "brought" });
  });

  it("keeps the phase, and says the quiet lines with the day in the language's own order", () => {
    const repeat = done({}, { known: 23 });
    expect(said(undefined, repeat, 0)).toMatchObject({ phase: "nothing_new", line: "Nothing new. You brought in these 23 messages on Nov 8, 2025." });
    expect(said("ko", repeat, 0)).toMatchObject({ phase: "nothing_new", line: "새로운 것이 없어요. 이 메시지 23개는 2025년 11월 8일에 이미 가져왔어요." });
    expect(said("es", repeat, 0)).toMatchObject({ phase: "nothing_new" });
    expect(said("es", repeat, 0).line).toMatch(/^Nada nuevo\. Ya habías traído estos 23 mensajes el 8 nov/u);
    const some = done({}, { known: 5 });
    expect(said("ko", some, 2).quiet).toBe("이 메시지 23개 중 5개는 2025년 11월 8일에 이미 가져와서 다시 읽지 않았어요.");
    expect(said("es", some, 2).quiet).toContain("5 de estos 23 mensajes ya los habías traído");
  });

  it("says a forgotten import, and the title of each way it came in", () => {
    expect(importStatus({ state: "forgotten", from: "claude", thisYear: 0, language: "ko" })).toMatchObject({
      title: "Claude에서 가져왔어요",
      phase: "forgotten",
    });
    expect(importStatus({ state: "forgotten", from: "claude", thisYear: 0, language: "es" }).line).toBe("Olvidado. No se conserva nada de esto.");
    expect(importStatus({ state: "forgotten", from: "claude", thisYear: 0 }).line).toBe("Forgotten. Nothing from it is kept.");
    expect(importTitle("file", "file", "es")).toBe("Importado desde un archivo");
    expect(importTitle("file", "file")).toBe("Imported from a file");
  });

  it("picks a language only for the two it has words for", () => {
    expect([importLanguage("ko"), importLanguage("es"), importLanguage("en"), importLanguage(undefined), importLanguage("ko-KR")]).toEqual([
      "ko",
      "es",
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("never uses an em dash or names the being an agent, assistant or bot, in any of its lines", () => {
    for (const language of ["ko", "es"]) {
      const text = importText(language);
      const lines = [
        text.importingHistory("ChatGPT"),
        text.importingFile,
        text.importingPaste(undefined),
        text.heldNotRead(1, 1, "9 nov"),
        text.goneNotRead(2, 5),
        text.inForgotten(1),
        text.nothingNew(1, undefined),
        text.noneKept,
        text.alreadyThere,
        text.notAboutYou,
        text.forgotten,
        text.readingMonth(text.month("2024-03-05")),
        text.readingParts(2, 9),
        text.writingPagesOf(1, 2),
        text.pausedSparks,
        text.pausedSoon,
        text.newRead(1, 4),
        text.broughtIn(2, text.day("2024-03-05", 2026)),
        text.cutKeys,
        text.cutSpendReached("x"),
        text.cutWrong,
      ];
      for (const line of lines) {
        expect(line).not.toMatch(/—|에이전트|어시스턴트|봇|agente|asistente|\bbot\b/u);
      }
    }
    expect(importText("ko").month("2024-03-05")).toBe("2024년 3월");
    expect(importText("es").month("2024-03-05")).toBe("marzo de 2024");
  });
});
