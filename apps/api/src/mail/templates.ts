// Every email Sylo sends a person, each as words on the one layout (./layout.ts). A new kind of email follows ./EMAILS.md: it is written here, in
// all three languages side by side, and drawn by `renderEmail`, never as HTML of its own.
//
// The words follow the copy lint (tools/src/lint-copy.ts): Sylo, never "assistant", "agent" or "bot", and no em dash. None of them is the person's:
// the facts an email names (a device's kind, a time) are ours, and the layout escapes them all the same.

import type { platforms } from "@sylo/protocol/api/routes";
import { STAGING_DOWNLOAD_PAGE } from "@sylo/protocol/deployments";
import type { Environment } from "../config.ts";
import { dayAndTime, type EmailLanguage } from "./language.ts";
import { type Block, type EmailParts, type RenderedEmail, renderEmail } from "./layout.ts";

/** The kinds of device a registration names (rule 24). */
export type DevicePlatform = (typeof platforms)[number];

/** How long a sign-in code works, in minutes, as the email says it. */
export const CODE_MINUTES = 10;

// Production's desktop downloads are on the public site, whose /download production's link Worker serves: no host of the deployment table, so
// a tools test holds this to the app's own copy.
export const PRODUCTION_DOWNLOAD_PAGE = "https://sylo.im/download";

/**
 * Where the welcome and the nudge send someone who wants Sylo on another device: the download page of the environment the backend checks under,
 * whose builds are the ones that reach it, as the app's own is (rule 211). Staging's for a local backend too, as no machine publishes releases.
 */
export const DOWNLOAD_PAGES: Readonly<Record<Environment, string>> = {
  local: STAGING_DOWNLOAD_PAGE,
  staging: STAGING_DOWNLOAD_PAGE,
  production: PRODUCTION_DOWNLOAD_PAGE,
};

/** Words for one language, made from what the email needs to say. */
type Words<Args extends unknown[]> = Record<EmailLanguage, (...args: Args) => Omit<EmailParts, "language">>;

function draw<Args extends unknown[]>(words: Words<Args>, language: EmailLanguage, ...args: Args): RenderedEmail {
  return renderEmail({ language, ...words[language](...args) });
}

const text = (words: string): Block => ({ kind: "text", text: words });

// ── the sign-in code ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const signInWords: Words<[code: string]> = {
  en: (code) => ({
    // The code stays out of the subject and the preview line, which lock screens and notification previews show.
    subject: "Your Sylo sign-in code",
    preview: `It works once, for the next ${CODE_MINUTES} minutes.`,
    heading: "Your sign-in code",
    blocks: [text("Use this code to sign in to Sylo."), { kind: "code", code }],
    note: `It works once, for the next ${CODE_MINUTES} minutes. If you didn't ask for it, you can ignore this email: nobody gets in without the code.`,
    reason: "You got this because someone asked to sign in to Sylo with this address.",
  }),
  ko: (code) => ({
    subject: "사일로 로그인 코드",
    preview: `한 번만, 앞으로 ${CODE_MINUTES}분 동안 쓸 수 있어요.`,
    heading: "로그인 코드",
    // biome-ignore lint/security/noSecrets: Korean prose, not a secret.
    blocks: [text("사일로에 로그인하려면 이 코드를 입력해 주세요."), { kind: "code", code }],
    note: `코드는 한 번만, 앞으로 ${CODE_MINUTES}분 동안 쓸 수 있어요. 요청하신 적이 없다면 이 메일은 무시해도 돼요. 코드 없이는 아무도 들어올 수 없어요.`,
    reason: "누군가 이 주소로 사일로 로그인을 요청해서 보내 드린 메일이에요.",
  }),
  es: (code) => ({
    subject: "Tu código de acceso a Sylo",
    preview: `Funciona una sola vez, durante los próximos ${CODE_MINUTES} minutos.`,
    heading: "Tu código de acceso",
    blocks: [text("Usa este código para iniciar sesión en Sylo."), { kind: "code", code }],
    note: `Funciona una sola vez, durante los próximos ${CODE_MINUTES} minutos. Si no lo pediste, puedes ignorar este correo: nadie entra sin el código.`,
    reason: "Recibes esto porque alguien pidió iniciar sesión en Sylo con esta dirección.",
  }),
};

/** The sign-in email. `code` is as shown: digits, or a standalone server's letters in two groups of four; the layout refuses anything else. */
export function signInEmail(code: string, language: EmailLanguage = "en"): RenderedEmail {
  return draw(signInWords, language, code);
}

// ── welcome ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const welcomeWords: Words<[downloadPage: string]> = {
  en: (downloadPage) => ({
    subject: "Welcome to Sylo",
    preview: "Your Sylo is set up and ready.",
    heading: "Welcome to Sylo",
    blocks: [
      text("Your Sylo is set up. Open Sylo on your phone or computer whenever you like, and pick up where you left off."),
      text("If you wrote down recovery words, keep them somewhere safe. With them you can get back into your account even if you lose every device."),
    ],
    button: { label: "Get Sylo on another device", url: downloadPage },
    reason: "You got this because you just set up Sylo with this address.",
  }),
  ko: (downloadPage) => ({
    subject: "사일로에 오신 걸 환영해요",
    preview: "사일로 준비가 끝났어요.",
    heading: "사일로에 오신 걸 환영해요",
    blocks: [
      text("사일로 설정이 끝났어요. 휴대폰이나 컴퓨터에서 언제든 사일로를 열고 하던 일을 이어서 하세요."),
      text("복구 단어를 적어 두셨다면 안전한 곳에 보관해 주세요. 기기를 모두 잃어버려도 복구 단어가 있으면 계정에 다시 들어올 수 있어요."),
    ],
    button: { label: "다른 기기에서 사일로 받기", url: downloadPage },
    reason: "이 주소로 사일로를 막 설정하셔서 보내 드린 메일이에요.",
  }),
  es: (downloadPage) => ({
    subject: "Te damos la bienvenida a Sylo",
    preview: "Tu Sylo ya está listo.",
    heading: "Te damos la bienvenida a Sylo",
    blocks: [
      text("Tu Sylo ya está configurado. Abre Sylo en tu teléfono o tu computadora cuando quieras y sigue donde lo dejaste."),
      text(
        "Si anotaste tus palabras de recuperación, guárdalas en un lugar seguro. Con ellas puedes volver a entrar a tu cuenta aunque pierdas todos tus dispositivos.",
      ),
    ],
    button: { label: "Instalar Sylo en otro dispositivo", url: downloadPage },
    reason: "Recibes esto porque acabas de configurar Sylo con esta dirección.",
  }),
};

/** The welcome: once, when the person's account first starts (their first head is stored). Its button is `environment`'s download page. */
export function welcomeEmail(environment: Environment, language: EmailLanguage = "en"): RenderedEmail {
  return draw(welcomeWords, language, DOWNLOAD_PAGES[environment]);
}

// ── security: a new device ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The kind of device a registration names (rule 24), as each language says it in an email. */
const PLATFORM_NAMES: Record<EmailLanguage, Record<DevicePlatform, string>> = {
  en: { ios: "iPhone or iPad", android: "Android", macos: "Mac", windows: "Windows PC", linux: "Linux computer", web: "Web browser", terminal: "Terminal" },
  ko: { ios: "iPhone 또는 iPad", android: "Android", macos: "Mac", windows: "Windows PC", linux: "Linux 컴퓨터", web: "웹 브라우저", terminal: "터미널" },
  es: {
    ios: "iPhone o iPad",
    android: "Android",
    macos: "Mac",
    windows: "PC con Windows",
    linux: "Equipo con Linux",
    web: "Navegador web",
    terminal: "Terminal",
  },
};

const deviceWords: Words<[device: string, when: string]> = {
  en: (device, when) => ({
    subject: "A new device joined your Sylo",
    preview: `${device}, ${when}`,
    heading: "A new device joined your Sylo",
    blocks: [
      text("A new device can now use your Sylo."),
      {
        kind: "facts",
        rows: [
          { label: "Device", value: device },
          { label: "When", value: when },
        ],
      },
    ],
    note: "If this was you, there's nothing to do. If you don't know this device, open Sylo on a device you trust, find it in your devices and remove it.",
    reason: "You got this because a device was added to the Sylo account for this address.",
  }),
  ko: (device, when) => ({
    subject: "새 기기가 사일로에 추가됐어요",
    preview: `${device}, ${when}`,
    heading: "새 기기가 사일로에 추가됐어요",
    blocks: [
      text("이제 새 기기에서 사일로를 쓸 수 있어요."),
      {
        kind: "facts",
        rows: [
          { label: "기기", value: device },
          { label: "시간", value: when },
        ],
      },
    ],
    // biome-ignore lint/security/noSecrets: Korean prose, not a secret.
    note: "직접 추가하셨다면 따로 할 일은 없어요. 모르는 기기라면 믿을 수 있는 기기에서 사일로를 열고, 기기 목록에서 찾아 삭제해 주세요.",
    reason: "이 주소의 사일로 계정에 기기가 추가돼서 보내 드린 메일이에요.",
  }),
  es: (device, when) => ({
    subject: "Un dispositivo nuevo se unió a tu Sylo",
    preview: `${device}, ${when}`,
    heading: "Un dispositivo nuevo se unió a tu Sylo",
    blocks: [
      text("Un dispositivo nuevo ya puede usar tu Sylo."),
      {
        kind: "facts",
        rows: [
          { label: "Dispositivo", value: device },
          { label: "Cuándo", value: when },
        ],
      },
    ],
    note: "Si fuiste tú, no tienes que hacer nada. Si no reconoces este dispositivo, abre Sylo en uno de confianza, búscalo en tus dispositivos y quítalo.",
    reason: "Recibes esto porque se agregó un dispositivo a la cuenta de Sylo de esta dirección.",
  }),
};

/** The notice that a new device registered on an account that already had one (rule 24): its kind and when, in UTC. Nothing that names it. */
export function deviceEmail(platform: DevicePlatform, at: number, language: EmailLanguage = "en"): RenderedEmail {
  return draw(deviceWords, language, PLATFORM_NAMES[language][platform], dayAndTime(at, language));
}

// ── security: recovery words changed ─────────────────────────────────────────────────────────────────────────────────────────────────────

const recoveryWords: Words<[when: string]> = {
  en: (when) => ({
    subject: "Your Sylo recovery words changed",
    preview: `New recovery words were set on ${when}.`,
    heading: "Your recovery words changed",
    blocks: [
      text("New recovery words were set for your Sylo. Your old words no longer get you back into your account."),
      { kind: "facts", rows: [{ label: "When", value: when }] },
    ],
    note: "If this was you, there's nothing to do. If it wasn't, open Sylo on a device you trust, check your devices, and make new recovery words.",
    reason: "You got this because the recovery words of the Sylo account for this address changed.",
  }),
  ko: (when) => ({
    subject: "사일로 복구 단어가 바뀌었어요",
    preview: `${when}에 새 복구 단어가 설정됐어요.`,
    heading: "복구 단어가 바뀌었어요",
    blocks: [
      text("사일로에 새 복구 단어가 설정됐어요. 이전 복구 단어로는 더 이상 계정에 다시 들어올 수 없어요."),
      { kind: "facts", rows: [{ label: "시간", value: when }] },
    ],
    note: "직접 바꾸셨다면 따로 할 일은 없어요. 그렇지 않다면 믿을 수 있는 기기에서 사일로를 열고, 기기 목록을 확인한 뒤 새 복구 단어를 만들어 주세요.",
    reason: "이 주소의 사일로 계정 복구 단어가 바뀌어서 보내 드린 메일이에요.",
  }),
  es: (when) => ({
    subject: "Tus palabras de recuperación de Sylo cambiaron",
    preview: `Se configuraron palabras de recuperación nuevas el ${when}.`,
    heading: "Tus palabras de recuperación cambiaron",
    blocks: [
      text("Se configuraron palabras de recuperación nuevas para tu Sylo. Tus palabras anteriores ya no te permiten volver a entrar a tu cuenta."),
      { kind: "facts", rows: [{ label: "Cuándo", value: when }] },
    ],
    note: "Si fuiste tú, no tienes que hacer nada. Si no, abre Sylo en un dispositivo de confianza, revisa tus dispositivos y crea palabras de recuperación nuevas.",
    reason: "Recibes esto porque cambiaron las palabras de recuperación de la cuenta de Sylo de esta dirección.",
  }),
};

/** The notice that the account's recovery wrap was replaced by another (rule 96): new words, and the old ones stop working through the backend. */
export function recoveryEmail(at: number, language: EmailLanguage = "en"): RenderedEmail {
  return draw(recoveryWords, language, dayAndTime(at, language));
}

// ── the nudge ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const nudgeWords: Words<[stopUrl: string, downloadPage: string]> = {
  en: (stopUrl, downloadPage) => ({
    subject: "Your Sylo is almost ready",
    preview: "Finish setting up whenever you're ready.",
    heading: "Finish setting up your Sylo",
    blocks: [text("You signed in to Sylo but didn't finish setting up. Open Sylo where you signed in, and pick up where you left off.")],
    button: { label: "Download Sylo", url: downloadPage },
    note: "This is the only reminder we'll send.",
    reason: "You got this because you signed in to Sylo with this address.",
    stop: { label: "Don't email me reminders", url: stopUrl },
  }),
  ko: (stopUrl, downloadPage) => ({
    subject: "사일로 설정이 거의 끝났어요",
    // biome-ignore lint/security/noSecrets: Korean prose, not a secret.
    preview: "준비되면 언제든 설정을 마무리하세요.",
    // biome-ignore lint/security/noSecrets: Korean prose, not a secret.
    heading: "사일로 설정을 마무리하세요",
    // biome-ignore lint/security/noSecrets: Korean prose, not a secret.
    blocks: [text("사일로에 로그인하셨지만 설정을 마치지 않으셨어요. 로그인했던 곳에서 사일로를 열고 이어서 진행해 주세요.")],
    button: { label: "사일로 다운로드", url: downloadPage },
    note: "알림 메일은 이번 한 번만 보내 드려요.",
    // biome-ignore lint/security/noSecrets: Korean prose, not a secret.
    reason: "이 주소로 사일로에 로그인하셔서 보내 드린 메일이에요.",
    stop: { label: "알림 메일 받지 않기", url: stopUrl },
  }),
  es: (stopUrl, downloadPage) => ({
    subject: "Tu Sylo está casi listo",
    preview: "Termina la configuración cuando quieras.",
    heading: "Termina de configurar tu Sylo",
    blocks: [text("Iniciaste sesión en Sylo, pero no terminaste la configuración. Abre Sylo donde iniciaste sesión y sigue donde lo dejaste.")],
    button: { label: "Descargar Sylo", url: downloadPage },
    note: "Es el único recordatorio que te enviaremos.",
    reason: "Recibes esto porque iniciaste sesión en Sylo con esta dirección.",
    stop: { label: "No quiero recibir recordatorios", url: stopUrl },
  }),
};

/**
 * The one reminder to someone who signed in but never started their account. It isn't about the account's safety, so it carries `stopUrl`; its
 * button is `environment`'s download page.
 */
export function nudgeEmail(stopUrl: string, environment: Environment, language: EmailLanguage = "en"): RenderedEmail {
  return draw(nudgeWords, language, stopUrl, DOWNLOAD_PAGES[environment]);
}

// ── deleting an account (rule 126) ───────────────────────────────────────────────────────────────────────────────────────────────────────

const deletedWords: Words<[when: string]> = {
  en: (when) => ({
    subject: "Your Sylo account was deleted",
    preview: `Deleted on ${when}.`,
    heading: "Your account was deleted",
    blocks: [text(`Your Sylo account and everything in it were deleted on ${when}.`)],
    note: "If you sign up again with this address, you start a new, empty account.",
    reason: "You got this because this address belonged to a Sylo account.",
  }),
  ko: (when) => ({
    subject: "사일로 계정이 삭제됐어요",
    preview: `${when}에 삭제됐어요.`,
    heading: "계정이 삭제됐어요",
    blocks: [text(`사일로 계정과 그 안의 모든 내용이 ${when}에 삭제됐어요.`)],
    note: "이 주소로 다시 가입하면 비어 있는 새 계정으로 시작해요.",
    reason: "이 주소가 사일로 계정에 쓰였기 때문에 보내 드린 메일이에요.",
  }),
  es: (when) => ({
    subject: "Tu cuenta de Sylo fue eliminada",
    preview: `Se eliminó el ${when}.`,
    heading: "Tu cuenta fue eliminada",
    blocks: [text(`Tu cuenta de Sylo y todo lo que había en ella se eliminaron el ${when}.`)],
    note: "Si te registras de nuevo con esta dirección, empiezas con una cuenta nueva y vacía.",
    reason: "Recibes esto porque esta dirección pertenecía a una cuenta de Sylo.",
  }),
};

const requestedWords: Words<[when: string]> = {
  en: (when) => ({
    subject: "Your Sylo account will be deleted",
    preview: `On ${when}, unless you keep it.`,
    heading: "Your account will be deleted",
    blocks: [text(`Your Sylo account will be deleted on ${when}.`)],
    note: "Changed your mind? Open Sylo on any of your devices and tap Keep my account.",
    reason: "You got this because a deletion was asked for on one of your devices.",
  }),
  ko: (when) => ({
    subject: "사일로 계정이 삭제될 예정이에요",
    preview: `${when}에 삭제돼요.`,
    heading: "계정이 삭제될 예정이에요",
    blocks: [text(`사일로 계정이 ${when}에 삭제돼요.`)],
    // biome-ignore lint/security/noSecrets: Korean prose, not a secret.
    note: "마음이 바뀌셨나요? 기기에서 사일로를 열고 '계정 유지하기'를 눌러 주세요.",
    reason: "기기 중 하나에서 계정 삭제를 요청해서 보내 드린 메일이에요.",
  }),
  es: (when) => ({
    subject: "Tu cuenta de Sylo se eliminará",
    preview: `El ${when}, a menos que la conserves.`,
    heading: "Tu cuenta se eliminará",
    blocks: [text(`Tu cuenta de Sylo se eliminará el ${when}.`)],
    note: "¿Cambiaste de opinión? Abre Sylo en cualquiera de tus dispositivos y toca Conservar mi cuenta.",
    reason: "Recibes esto porque se pidió eliminar la cuenta desde uno de tus dispositivos.",
  }),
};

const cancelledWords: Words<[]> = {
  en: () => ({
    subject: "Your Sylo account will no longer be deleted",
    preview: "Everything stays as it was.",
    heading: "Your account is staying",
    blocks: [text("Your Sylo account will no longer be deleted.")],
    reason: "You got this because the deletion was cancelled on one of your devices.",
  }),
  ko: () => ({
    subject: "사일로 계정이 삭제되지 않아요",
    preview: "모든 내용이 그대로 유지돼요.",
    heading: "계정이 유지돼요",
    blocks: [text("사일로 계정은 더 이상 삭제되지 않아요.")],
    reason: "기기 중 하나에서 계정 삭제를 취소해서 보내 드린 메일이에요.",
  }),
  es: () => ({
    subject: "Tu cuenta de Sylo ya no se eliminará",
    preview: "Todo sigue como estaba.",
    heading: "Tu cuenta se queda",
    blocks: [text("Tu cuenta de Sylo ya no se eliminará.")],
    reason: "Recibes esto porque se canceló la eliminación desde uno de tus dispositivos.",
  }),
};

/**
 * The confirmation a purge sends (rule 126): that the account and everything in it were deleted, when, in UTC, and what signing up again with
 * the address does. Nothing else: no id, nothing they kept.
 */
export function deletedEmail(at: number, language: EmailLanguage = "en"): RenderedEmail {
  return draw(deletedWords, language, dayAndTime(at, language));
}

/**
 * The notice that a deletion was asked for (rule 126): when it happens, in UTC, and how to keep the account, in the words the app's button
 * uses. No link, and nothing in it acts on the account: keeping it takes the person's own device.
 */
export function deletionRequestedEmail(due: number, language: EmailLanguage = "en"): RenderedEmail {
  return draw(requestedWords, language, dayAndTime(due, language));
}

/** The notice that a pending deletion was cancelled (rule 126). */
export function deletionCancelledEmail(language: EmailLanguage = "en"): RenderedEmail {
  return draw(cancelledWords, language);
}

// ── an answer to a report ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const answerWords: Words<[answer: readonly Block[], when: string]> = {
  en: (answer, when) => ({
    subject: "An answer from the Sylo team",
    preview: `About the report you sent on ${when}.`,
    heading: "About your report",
    blocks: answer,
    note: "More to tell us? In Sylo, go to Settings, Help & support, Report an issue.",
    reason: `You got this because you sent the Sylo team a report from the app on ${when}.`,
  }),
  ko: (answer, when) => ({
    subject: "사일로 팀에서 답변을 드려요",
    preview: `${when}에 보내 주신 신고에 대한 답변이에요.`,
    heading: "보내 주신 신고에 대해",
    blocks: answer,
    note: "더 알려 주실 내용이 있나요? 사일로의 설정, 도움말 및 지원, 문제 신고에서 보내 주세요.",
    reason: `${when}에 앱에서 사일로 팀에 신고를 보내 주셔서 드리는 메일이에요.`,
  }),
  es: (answer, when) => ({
    subject: "Una respuesta del equipo de Sylo",
    preview: `Sobre el reporte que enviaste el ${when}.`,
    heading: "Sobre tu reporte",
    blocks: answer,
    note: "¿Quieres contarnos algo más? En Sylo, ve a Ajustes, Ayuda y soporte, Reportar un problema.",
    reason: `Recibes esto porque enviaste un reporte al equipo de Sylo desde la app el ${when}.`,
  }),
};

/**
 * The team's answer to a report the person sent (rule 241): a reviewer's own words, each line of them a paragraph, inside our words in the person's
 * language. It says when the report came and nothing of what it said, since an inbox is less private than the app it was sent from.
 */
export function feedbackAnswerEmail(answer: string, reported: number, language: EmailLanguage = "en"): RenderedEmail {
  const lines = answer.split("\n").map((line) => line.trim());
  return draw(answerWords, language, lines.filter((line) => line !== "").map(text), dayAndTime(reported, language));
}

// ── any other email ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What any other email says: a heading, a sentence or two, and at most one button and one quieter note (./EMAILS.md). */
export interface OtherEmail {
  readonly language: EmailLanguage;
  readonly subject: string;
  readonly preview: string;
  readonly heading: string;
  readonly paragraphs: readonly string[];
  readonly button?: { readonly label: string; readonly url: string };
  readonly note?: string;
  readonly reason: string;
  /** Required for anything that isn't about the account itself: a link that really stops this kind of email. */
  readonly stop?: { readonly label: string; readonly url: string };
}

/** The generic email: for anything the kinds above don't cover. Read ./EMAILS.md first. */
export function otherEmail(email: OtherEmail): RenderedEmail {
  const { paragraphs, ...rest } = email;
  return renderEmail({ ...rest, blocks: paragraphs.map(text) });
}
