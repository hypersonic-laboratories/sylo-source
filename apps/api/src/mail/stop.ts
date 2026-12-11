// The page a reminder's stop link opens (rule 214): `GET /mail/stop?k=<key>` asks, and its button posts back to the same address, which stops
// reminders to the key's user. A mail app's own Unsubscribe button posts there too (RFC 8058's one-click, from the email's List-Unsubscribe
// header). A GET changes nothing, so a link checker that opens every link in an inbox stops nobody's reminders. The page loads nothing, runs no
// script and logs only its status.

import { decodeBase64url } from "@sylo/protocol/base64url";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type pg from "pg";
import type { Logger } from "../log.ts";
import { type EmailLanguage, emailLanguage } from "./language.ts";
import { escapeHtml } from "./layout.ts";
import { MARK_SIZE, markDataUrl } from "./mark.ts";
import { STOP_PATH, stopReminders } from "./outbox.ts";

export interface StopDeps {
  readonly pool: pg.Pool;
  readonly now: () => number;
  readonly log: Logger;
}

type State = "ask" | "done" | "gone";

/** The name the header gives, as each language writes it in Sylo's emails. */
const NAME: Record<EmailLanguage, string> = { en: "Sylo", ko: "사일로", es: "Sylo" };

const WORDS: Record<EmailLanguage, Record<State, { readonly title: string; readonly body: string }> & { readonly button: string }> = {
  en: {
    ask: {
      title: "Stop reminder emails?",
      body: "Sylo sends one reminder to people who signed in but didn't finish setting up. Stop reminders and this address won't get them again. Sign-in codes and notices about your account's safety still come.",
    },
    done: { title: "Done", body: "This address won't get reminders from Sylo again. Sign-in codes and notices about your account's safety still come." },
    gone: { title: "This link doesn't work", body: "It may be from an old email. Nothing was changed." },
    button: "Stop reminders",
  },
  ko: {
    ask: {
      // biome-ignore lint/security/noSecrets: Korean prose, not a secret.
      title: "알림 메일을 그만 받으시겠어요?",
      // biome-ignore lint/security/noSecrets: Korean prose, not a secret.
      body: "사일로는 로그인했지만 설정을 마치지 않은 분께 알림 메일을 한 번 보내 드려요. 그만 받기를 누르면 이 주소로 다시 보내지 않아요. 로그인 코드와 계정 보안 알림은 계속 받으세요.",
    },
    done: { title: "완료됐어요", body: "이 주소로는 사일로 알림 메일을 다시 보내지 않아요. 로그인 코드와 계정 보안 알림은 계속 받으세요." },
    gone: { title: "이 링크는 쓸 수 없어요", body: "오래된 메일의 링크일 수 있어요. 아무것도 바뀌지 않았어요." },
    button: "알림 메일 그만 받기",
  },
  es: {
    ask: {
      title: "¿Dejar de recibir recordatorios?",
      body: "Sylo envía un recordatorio a quienes iniciaron sesión pero no terminaron la configuración. Si los detienes, esta dirección no los volverá a recibir. Los códigos de acceso y los avisos sobre la seguridad de tu cuenta siguen llegando.",
    },
    done: {
      title: "Listo",
      body: "Esta dirección no volverá a recibir recordatorios de Sylo. Los códigos de acceso y los avisos sobre la seguridad de tu cuenta siguen llegando.",
    },
    gone: { title: "Este enlace no funciona", body: "Puede ser de un correo antiguo. No se cambió nada." },
    button: "Dejar de recibir recordatorios",
  },
};

// The page may load nothing and run nothing; its one image is the mark, inline, and its one form posts back to itself.
const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

/** The stop page, in the layout's colours (./layout.ts): a card on Sylo Light's soft wash, light or dark as the browser is. */
export function stopPage(language: EmailLanguage, state: State): string {
  const words = WORDS[language];
  const { title, body } = words[state];
  const form = state === "ask" ? `<form method="post"><button type="submit">${escapeHtml(words.button)}</button></form>` : "";
  return [
    "<!doctype html>",
    `<html lang="${language}">`,
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="light dark">',
    '<meta name="robots" content="noindex">',
    `<title>${escapeHtml(title)}</title>`,
    "<style>",
    ":root{color-scheme:light dark;--page:#F6F7FB;--wash:linear-gradient(135deg,#EDF5FF 0%,#FBF0FB 50%,#FFF2EC 100%);--card:#FFFFFF;--edge:#E6E7EC;--ink:#111217;--ink2:#5D5D68}",
    "@media (prefers-color-scheme:dark){:root{--page:#0B0B0C;--wash:linear-gradient(135deg,#131720 0%,#1A1420 50%,#1E1512 100%);--card:#141416;--edge:#26262B;--ink:#F5F5F6;--ink2:#B0B0B8}}",
    "*{box-sizing:border-box}",
    "body{margin:0;min-height:100vh;background:var(--page);background-image:var(--wash);font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;display:flex;align-items:center;justify-content:center;padding:24px 16px}",
    ".page{width:100%;max-width:480px}",
    "header{display:flex;align-items:center;gap:10px;padding:0 4px 20px;font-size:19px;line-height:24px;font-weight:600;letter-spacing:-0.2px;color:var(--ink)}",
    "header img{display:block}",
    "main{width:100%;word-break:keep-all;background:var(--card);border:1px solid var(--edge);border-radius:24px;padding:36px 32px}",
    "h1{margin:0 0 12px;font-size:24px;line-height:31px;font-weight:600;letter-spacing:-0.3px;color:var(--ink)}",
    "p{margin:0;font-size:16px;line-height:24px;color:var(--ink2)}",
    "form{margin:24px 0 0}",
    "button{appearance:none;border:0;border-radius:999px;padding:0 28px;height:48px;font-family:inherit;font-size:16px;line-height:48px;font-weight:600;color:#FFFFFF;background:#2D74B6;background-image:linear-gradient(100deg,#2D74B6 0%,#7F56BD 52%,#C94A2E 100%);cursor:pointer;transition:transform 120ms cubic-bezier(.23,1,.32,1)}",
    "button:active{transform:scale(.97)}",
    "button:focus-visible{outline:2px solid #2F7EC0;outline-offset:3px}",
    "@media (prefers-reduced-motion:reduce){button{transition:none}}",
    "</style>",
    "</head>",
    "<body>",
    `<div class="page"><header><img src="${markDataUrl()}" width="${MARK_SIZE.width}" height="${MARK_SIZE.height}" alt="">${escapeHtml(NAME[language])}</header>`,
    `<main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p>${form}</main></div>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

// The key a link carries: 32 bytes, b64u. Anything else is no user's.
function keyOf(c: Context): Uint8Array | undefined {
  const key = decodeBase64url(c.req.query("k") ?? "");
  return key?.length === 32 ? key : undefined;
}

function answer(c: Context, language: EmailLanguage, state: State, status: 200 | 404): Response {
  c.header("cache-control", "no-store");
  c.header("content-security-policy", CSP);
  c.header("referrer-policy", "no-referrer");
  return c.html(stopPage(language, state), status);
}

/** `GET` and `POST` `/mail/stop` (rule 214). */
export function addStopRoutes(app: Hono, deps: StopDeps): void {
  app.get(STOP_PATH, (c) => {
    const language = emailLanguage(c.req.header("accept-language"));
    const status = keyOf(c) === undefined ? 404 : 200;
    deps.log.event("mail.stop", { method: "GET", status });
    return answer(c, language, status === 200 ? "ask" : "gone", status);
  });
  // The body is never read: the page's form sends none, and a mail app's one-click sends `List-Unsubscribe=One-Click`, which says nothing more.
  app.post(STOP_PATH, bodyLimit({ maxSize: 1024, onError: (c) => c.text("too large", 413) }), async (c) => {
    const language = emailLanguage(c.req.header("accept-language"));
    const key = keyOf(c);
    const stopped = key !== undefined && (await stopReminders(deps.pool, key, deps.now()));
    deps.log.event("mail.stop", { method: "POST", status: stopped ? 200 : 404 });
    return answer(c, language, stopped ? "done" : "gone", stopped ? 200 : 404);
  });
}
