// biome-ignore-all lint/security/noSecrets: Korean and Spanish words of the chat, not secrets.
import { describe, expect, test } from "vitest";
import { notices } from "./checkpoint.ts";
import { noticeWordsFor } from "./notice-words.ts";
import { CLOSING_LINES, RUN_NOTICES, toldLine } from "./runs.ts";
import { NO_ANSWER_LINE, NOTICES } from "./turns.ts";

const TITLE = "Book flights";
const closings = Object.keys(CLOSING_LINES) as (keyof typeof CLOSING_LINES)[];
const HANGUL = /[가-힯]/u;

describe("the notices in the person's language", () => {
  test("English, no language and a language not held have no table: the text stays as it was", () => {
    for (const tag of [undefined, "en", "en-US", "fr", ""]) {
      expect(noticeWordsFor(tag)).toBeUndefined();
    }
    expect(noticeWordsFor("ko-KR")).toBeDefined();
    expect(noticeWordsFor("es_MX")).toBeDefined();
  });

  test.each(["ko", "es"])("every turn notice and task notice has %s words, with the title left as it is", (tag) => {
    const words = noticeWordsFor(tag);
    if (words === undefined) {
      throw new Error("no table");
    }
    for (const notice of notices) {
      const turn = words.turn[notice];
      const run = words.run[notice](TITLE);
      for (const text of [turn, run]) {
        expect(text.length).toBeGreaterThan(10);
        expect(text).not.toMatch(/—/u);
        expect(text).not.toMatch(/agente|asistente|bot\b|에이전트|어시스턴트|봇/iu);
      }
      expect(turn).not.toBe(NOTICES[notice]);
      expect(run).not.toBe(RUN_NOTICES[notice](TITLE));
      expect(run).toContain(`"${TITLE}"`);
      // a title with a full stop in it stays whole
      expect(words.run[notice]("A. B")).toContain('"A. B"');
    }
    for (const cause of closings) {
      expect(words.closing[cause](TITLE)).toContain(`"${TITLE}"`);
      expect(words.closing[cause](TITLE)).not.toBe(CLOSING_LINES[cause](TITLE));
    }
    expect(words.unfinished(TITLE)).toContain(`"${TITLE}"`);
    expect(words.noAnswer).not.toBe(NO_ANSWER_LINE);
  });

  test("Korean is polite informal Korean, Spanish is Spanish", () => {
    const ko = noticeWordsFor("ko");
    const es = noticeWordsFor("es");
    for (const notice of notices) {
      expect(ko?.turn[notice]).toMatch(HANGUL);
      expect(es?.turn[notice]).not.toMatch(HANGUL);
    }
    expect(ko?.turn.sparks_out).toContain("스파크");
    expect(es?.turn.sparks_out).toContain("Sparks");
    expect(es?.run.sparks_out(TITLE)).toBe(
      `Tuve que parar "${TITLE}" porque usé todos los Sparks de esta semana. Pídemelo de nuevo cuando se recarguen y lo retomo.`,
    );
  });

  test("the brackets of a model's trouble say the kind and the way out", () => {
    expect(noticeWordsFor("es")?.turn.model_down).toBe("Tengo problemas para conectar con el modelo (sin conexión). Inténtalo de nuevo en un momento.");
    expect(noticeWordsFor("ko")?.turn.model_refused).toContain("(키가 맞지 않아요)");
    expect(noticeWordsFor("es")?.run.model_no_money(TITLE)).toContain("(sin crédito)");
  });

  test("a task's told line and the written-up line follow the language, and English is unchanged", () => {
    expect(toldLine(TITLE, "failed", { text: "" })).toBe(`"${TITLE}" ended without finishing.`);
    expect(toldLine(TITLE, "failed", { text: "" }, "es")).toBe(`"${TITLE}" terminó sin completarse.`);
    expect(toldLine(TITLE, "done", { text: "" }, "ko")).toBe(`"${TITLE}" 작업을 마쳤어요.`);
    expect(toldLine(TITLE, "done", { text: "" }, "en")).toBe(CLOSING_LINES.done(TITLE));
    expect(noticeWordsFor("ko")?.writtenUp).toMatch(HANGUL);
  });
});
