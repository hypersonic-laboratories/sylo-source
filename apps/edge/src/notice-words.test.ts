// The fixed words of a notification in the person's language: each ask kind, a finished task, the name before one was given, an approval's action
// phrase and a coding session's line, in Korean and Spanish, with English (and no language) the text the code always had.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { type Notice, noticeSchema } from "@sylo/protocol/client/notice";
import { describe, expect, it } from "vitest";
import { actionWords } from "./journal-actions.ts";
import { noticeLanguage } from "./notice-words.ts";
import { askTitle, Notifier, type SealedNotice } from "./notifier.ts";

function harness(language: string | undefined, options: { agent?: string } = {}) {
  const kept = new Map<string, unknown>();
  const notices: Notice[] = [];
  const windows: (() => void)[] = [];
  const lasting: Promise<void>[] = [];
  const notifier = new Notifier({
    kv: { get: <T>(key: string) => kept.get(key) as T | undefined, put: (key, value) => void kept.set(key, value), delete: (key) => kept.delete(key) },
    clients: () => 0,
    agent: () => options.agent,
    language: () => language,
    approvalWords: (_card, tag) => actionWords({ kind: "send", members: { to: ["a@b.c", "d@e.f"] } } as never, tag),
    routineTitle: () => undefined,
    seal: (notice) => ({ id: "AAAAAAAAAAAAAAAAAAAAAA", envelope: encodeBase64url(new TextEncoder().encode(JSON.stringify(notice))) }),
    ask: (_kind, sealed?: SealedNotice) => {
      if (sealed !== undefined) {
        notices.push(noticeSchema.parse(JSON.parse(new TextDecoder().decode(decodeBase64url(sealed.envelope)))));
      }
      return Promise.resolve({ ok: true, sent: 1 } as const);
    },
    keepAlive: (work) => void lasting.push(work),
    now: () => 1_790_000_000_000,
    wait: () => new Promise<void>((resolve) => windows.push(resolve)),
  });
  const elapse = async (): Promise<void> => {
    windows.splice(0).forEach((resolve) => {
      resolve();
    });
    await Promise.all(lasting.splice(0));
  };
  const texts = (): (string | undefined)[] => notices.map((notice) => ("text" in notice ? notice.text : undefined));
  return { notifier, notices, elapse, texts };
}

const FRAMES: Record<string, ServerFrame> = {
  approval: { type: "card", cardId: "c-approval", kind: "approval", state: "open", action: "AAAA", expires: 9, runId: "run-9" },
  routine: { type: "card", cardId: "c-routine", kind: "routine", state: "open", schedule: { at: [450], tz: "UTC" }, scopes: ["core"], expires: 9 },
  confirm: { type: "confirm_card", cardId: "c-confirm", state: "open", what: "command", command: "email send", flags: {}, expires: 9 },
  signin: {
    type: "signin",
    state: "open",
    requestId: "AAAAAAAAAAAAAAAAAAAAAA",
    runId: "run-1",
    fill: "AAAAAAAAAAAAAAAAAAAAAA",
    key: "AAAA",
    origin: "https://login.example.com",
    top: "https://www.example.com/account",
    field: "password",
    username: true,
    expires: 9,
  },
  payment: {
    type: "pay",
    state: "open",
    requestId: "BBBBBBBBBBBBBBBBBBBBBB",
    runId: "run-1",
    top: "https://shop.example.com",
    merchant: "example.com",
    amount: 2499,
    currency: "USD",
    recogniser: "stripe",
    host: "api.stripe.com",
    expires: 9,
  },
};

const EXPECTED: Record<string, Record<string, string>> = {
  approval: {
    en: "Needs your OK: sending an email to a@b.c and 1 more",
    ko: "확인이 필요해요: a@b.c 외 1명에게 이메일 보내기",
    es: "Necesita tu visto bueno: enviar un correo a a@b.c y 1 más",
  },
  routine: { en: "Needs your OK: a routine", ko: "확인이 필요해요: 루틴", es: "Necesita tu visto bueno: una rutina" },
  confirm: { en: "Needs your OK: email send", ko: "확인이 필요해요: email send", es: "Necesita tu visto bueno: email send" },
  signin: { en: "Sign in to www.example.com", ko: "www.example.com에 로그인해 주세요", es: "Inicia sesión en www.example.com" },
  payment: { en: "Payment to approve", ko: "승인할 결제가 있어요", es: "Pago por aprobar" },
};

describe("a card's line in the person's language", () => {
  for (const [kind, frame] of Object.entries(FRAMES)) {
    for (const [tag, language] of [
      ["en", "en"],
      ["undefined", undefined],
      ["ko", "ko"],
      ["es", "es"],
      ["fr", "fr"],
    ] as const) {
      it(`${kind}: ${tag}`, async () => {
        const { notifier, elapse, texts } = harness(language);
        notifier.noticed(frame);
        await elapse();
        const want = EXPECTED[kind];
        expect(texts()).toEqual([want?.[language === "ko" || language === "es" ? language : "en"]]);
      });
    }
  }
});

describe("askTitle", () => {
  it("says question, handover and the Vault requests in each language, and keeps English without one", () => {
    const vault = [
      { what: "login", op: "add", site: "netflix.com" },
      { what: "login", op: "edit", site: "netflix.com" },
      { what: "card", op: "add" },
      { what: "card", op: "edit" },
      { what: "autonomy", level: "proactive" },
      { what: "details", fields: ["dob"] },
    ] as const;
    const lines = (language: string | undefined) => vault.map((ask) => askTitle({ kind: "vault", ask } as never, language));
    expect(lines("ko")).toEqual([
      "금고에 로그인 추가: netflix.com",
      "금고에 로그인 수정: netflix.com",
      "금고에 카드 추가",
      "금고에 카드 수정",
      "사일로가 스스로 하는 일의 범위 바꾸기",
      "내 정보가 필요해요",
    ]);
    expect(lines("es")).toEqual([
      "Agregar un acceso a tu Bóveda para netflix.com",
      "Actualizar un acceso en tu Bóveda para netflix.com",
      "Agregar una tarjeta a tu Bóveda",
      "Actualizar una tarjeta en tu Bóveda",
      "Cambiar cuánto hace tu Sylo por su cuenta",
      "Hacen falta tus datos",
    ]);
    expect(lines(undefined)[0]).toBe("Add a login to your Vault for netflix.com");
    expect(lines("en")).toEqual(lines(undefined));
    expect(askTitle({ kind: "question", question: "Which time?" }, "ko")).toBe("Which time?");
    expect(askTitle({ kind: "handover", task: "Check flights" }, "ko")).toBe("직접 제어: Check flights");
    expect(askTitle({ kind: "handover", task: "Check flights" }, "es")).toBe("Tomar el control: Check flights");
    expect(askTitle({ kind: "handover" }, "es")).toBe("Tomar el control");
    expect(askTitle({ kind: "handover", task: "Check flights" })).toBe("Take control: Check flights");
    expect(askTitle({ kind: "approval" }, "ko")).toBe("확인이 필요해요");
  });

  it("names a sign-in without a usable site", () => {
    expect(askTitle({ kind: "signin", site: "not a host" }, "ko")).toBe("로그인이 필요해요");
    expect(askTitle({ kind: "signin", site: "not a host" }, "es")).toBe("Falta iniciar sesión");
    expect(askTitle({ kind: "signin" })).toBe("Sign in needed");
  });
});

describe("a coding session's line", () => {
  it("is said in the person's language, and English stays", async () => {
    const line = "A coding session is waiting for you.";
    const lines: Record<string, string | undefined> = { ko: "코딩 세션이 기다리고 있어요.", es: "Una sesión de código te está esperando.", en: line };
    for (const [language, want] of Object.entries(lines)) {
      const { notifier, elapse, texts } = harness(language);
      notifier.says({ id: "code1", open: () => true }, line);
      await elapse();
      expect(texts()).toEqual([want]);
    }
    const none = harness(undefined);
    none.notifier.says({ id: "code1", open: () => true }, line);
    await none.elapse();
    expect(none.texts()).toEqual([line]);
  });
});

describe("a finished task and the fallback name", () => {
  const started: ServerFrame = { type: "run_start", runId: "run-1", title: "Check my flights", at: 1 };
  const done: ServerFrame = { type: "run_end", runId: "run-1", outcome: "done", at: 2 };
  const quiet = async (language: string | undefined, named: boolean, titled: boolean) => {
    const { notifier, elapse, notices } = harness(language, named ? { agent: "Pip" } : {});
    if (titled) {
      notifier.noticed(started);
    }
    notifier.noticed(done);
    await elapse();
    const notice = notices[0];
    return {
      text: notice !== undefined && "text" in notice ? notice.text : undefined,
      agent: notice !== undefined && "agent" in notice ? notice.agent : undefined,
    };
  };

  it("says Finished in each language and keeps the task's title and the person's name for the being", async () => {
    expect(await quiet("ko", true, true)).toEqual({ text: "완료: Check my flights", agent: "Pip" });
    expect(await quiet("es", true, true)).toEqual({ text: "Listo: Check my flights", agent: "Pip" });
    expect(await quiet("en", true, true)).toEqual({ text: "Finished: Check my flights", agent: "Pip" });
    expect(await quiet(undefined, true, true)).toEqual({ text: "Finished: Check my flights", agent: "Pip" });
  });

  it("says a task with no title, and the name of a Sylo that has none, in each language", async () => {
    expect(await quiet("ko", false, false)).toEqual({ text: "작업을 마쳤어요", agent: "내 사일로" });
    expect(await quiet("es", false, false)).toEqual({ text: "Terminó una tarea", agent: "Tu Sylo" });
    expect(await quiet(undefined, false, false)).toEqual({ text: "Finished a task", agent: "Your Sylo" });
  });
});

describe("an approval's action in words", () => {
  const action = (kind: string, members: Record<string, unknown>) => ({ kind, members }) as never;
  it("reads each kind in Korean and Spanish, with English unchanged", () => {
    const purchase = action("purchase", { merchant: "Shop", amount: 450, currency: "USD" });
    expect(actionWords(purchase)).toBe("paying Shop $4.50");
    expect(actionWords(purchase, "ko")).toBe("Shop에 $4.50 결제하기");
    expect(actionWords(purchase, "es")).toBe("pagar $4.50 a Shop");
    const del = action("delete", { items: ["a", "b"], what: "email" });
    expect(actionWords(del)).toBe("deleting 2 emails");
    expect(actionWords(del, "ko")).toBe("email 2개 삭제하기");
    expect(actionWords(del, "es")).toBe("eliminar email (2)");
    expect(actionWords(action("call", {}), "es")).toBe("llamar a un negocio");
    expect(actionWords(action("event", { title: "Lunch" }), "ko")).toBe("캘린더에 Lunch 추가하기");
    expect(actionWords(action("event", { title: "Lunch", target: "x" }), "es")).toBe("cambiar Lunch en tu calendario");
    expect(actionWords(action("code", {}), "ko")).toBe("코딩 세션 이어가기");
    expect(actionWords(action("app", { tool: "Maps" }), "es")).toBe("usar Maps");
    expect(actionWords(action("share", { items: ["a"], what: "note" }), "ko")).toBe("note 1개 공유하기");
  });
});

describe("noticeLanguage", () => {
  it("picks ko and es by their primary part and English for the rest", () => {
    expect([
      noticeLanguage("ko"),
      noticeLanguage("es-MX"),
      noticeLanguage("ko_KR"),
      noticeLanguage("fr"),
      noticeLanguage(undefined),
      noticeLanguage("en"),
    ]).toEqual(["ko", "es", "ko", "en", "en", "en"]);
  });
});
