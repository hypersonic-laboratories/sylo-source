// The fixed lines your Sylo says on its own (proactive-words.ts) and the import progress words the server makes (import-status-words.ts), in the person's language:
// Korean and Spanish say what English says, English stays as it was for none and for a language with no words.
import type { SourceExtraction } from "@sylo/loop/sources";
import { describe, expect, it } from "vitest";
import { statusFor } from "./import-status-words.ts";
import { fallbackLine, recoveryLine, swapLine } from "./own-model.ts";
import { proactiveWords } from "./proactive-words.ts";

describe("the chat lines about the person's own model", () => {
  it("are English as ever for none, for English and for a language with no words", () => {
    for (const language of [undefined, "en", "fr"]) {
      expect(fallbackLine("openai", "bad_model", "gpt-5", language)).toBe(
        "Having trouble reaching OpenAI (model not available). Falling back to Sylo for now.",
      );
      expect(fallbackLine("chatgpt", "bad_model", "gpt-6", language)).toBe(
        "Having trouble reaching ChatGPT (plan can’t use gpt-6). Falling back to Sylo for now.",
      );
      expect(swapLine("A", "B", language)).toBe("Your ChatGPT plan can’t use A. Using B instead.");
      expect(recoveryLine("local", language)).toBe("Your local model is answering again.");
      expect(recoveryLine("openai", language)).toBe("OpenAI is answering again.");
    }
  });

  it("are said in Korean and Spanish, with the provider and the models as they are", () => {
    expect(fallbackLine("openai", "bad_model", "gpt-5", "ko")).toBe("OpenAI에 연결하는 데 문제가 있어요 (사용할 수 없는 모델). 우선 사일로로 대신 답할게요.");
    expect(fallbackLine("local", "down", undefined, "es")).toBe(
      "Tengo problemas para conectar con tu modelo local (sin conexión). Por ahora respondo con Sylo.",
    );
    expect(fallbackLine("chatgpt", "bad_model", "gpt-6", "es")).toContain("tu plan no puede usar gpt-6");
    expect(swapLine("A", "B", "ko")).toContain("(A)");
    expect(swapLine("A", "B", "es")).toBe("Tu plan de ChatGPT no puede usar A. Uso B en su lugar.");
    expect(recoveryLine("local", "es")).toBe("Tu modelo local vuelve a responder.");
    expect(recoveryLine("anthropic", "ko")).toBe("Claude 연결이 다시 돌아왔어요.");
  });
});

describe("the other fixed lines", () => {
  it("say the session, the pause and the Vault in each language without an em dash or a name for the being", () => {
    expect(proactiveWords("ko").session("app", "Mac", "ended")).toBe("Mac의 app 세션이 종료됐어요.");
    expect(proactiveWords("es").session("app", undefined, "finished")).toBe("La sesión app terminó su turno.");
    expect(proactiveWords(undefined).session("app", "Mac", "ended")).toBe("The app session on Mac ended.");
    for (const language of ["ko", "es"]) {
      const words = proactiveWords(language);
      for (const line of [words.routinesPaused, words.vaultUnconfirmed, words.reminderPrefix, words.reminderLate("x"), ...Object.values(words.problem)]) {
        expect(line).not.toMatch(/—|에이전트|어시스턴트|봇|agente|asistente|\bbot\b/u);
      }
    }
  });
});

describe("an import's progress words", () => {
  const history = { phase: "reading", from: "2024-03-01", to: "2024-09-30", messages: 100, read: 40, known: 20, day: "2024-03-05" };
  const extraction = {
    state: "reading",
    chunks: 10,
    done: 3,
    facts: 0,
    same: 0,
    leftOut: 0,
    dropped: 0,
    skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 },
    history,
  } as unknown as SourceExtraction;
  const base = { state: "kept", from: "chatgpt", extraction, knownDay: "2025-11-08", thisYear: 2026, reading: { began: 1 } } as const;

  it("say how it goes in the language, and as before in English", () => {
    expect(statusFor(base)).toMatchObject({
      title: "Importing your ChatGPT history",
      line: "Reading March 2024 · 20 of 80 new messages",
      detail: "20 you brought in on Nov 8, 2025",
    });
    expect(statusFor({ ...base, language: "ko" })).toMatchObject({
      title: "ChatGPT 기록 가져오는 중",
      line: "2024년 3월 읽는 중 · 새 메시지 80개 중 20개",
      detail: "2025년 11월 8일에 20개를 가져왔어요",
    });
    expect(statusFor({ ...base, language: "es" })).toMatchObject({
      title: "Importando tu historial de ChatGPT",
      line: "Leyendo marzo de 2024 · 20 de 80 mensajes nuevos",
    });
  });

  it("say why a reading stopped and that the allowance paused it, in the language", () => {
    const stopped = { ...extraction, state: "stopped", cut: "spend" } as unknown as SourceExtraction;
    expect(statusFor({ ...base, extraction: stopped, settled: { facts: 2, again: 0 }, language: "ko" })).toMatchObject({
      title: "일부만 가져왔어요",
      line: "새 사실 2개. 2024년 3월까지 읽었어요: 이 가져오기의 사용량을 다 썼어요",
    });
    expect(statusFor({ ...base, extraction: stopped, settled: { facts: 0, again: 0 } }).line).toBe(
      "Read as far as March 2024: this import used up its allowance",
    );
    const paused = { ...extraction, history: { ...history, phase: "paused", paused: "sparks" } } as unknown as SourceExtraction;
    expect(statusFor({ ...base, extraction: paused }).line).toContain("Paused until your Sparks renew");
    expect(statusFor({ ...base, extraction: paused, language: "es" }).line).toContain("En pausa hasta que se renueven tus Sparks");
  });
});
