// How an import is worded in the languages the app is written in besides English (Korean and Spanish): the one table `importStatus` (done and forgotten) and the
// server's progress and stop words both read, so no two places say an import two ways. English is the text each line always was. Fixed copy made from counts, a day
// and a fixed origin name: nothing the person pasted reaches it, and the being is never an agent, assistant or bot in any language.

/** A fixed origin name (`ChatGPT`), or none for a file and for an origin that is unknown. */
type Origin = string | undefined;

export interface ImportText {
  /** Importing, while it goes: by how the import came in. */
  readonly importingHistory: (origin: Origin) => string;
  readonly importingFile: string;
  readonly importingPaste: (origin: Origin) => string;
  /** Imported, once done. */
  readonly importedHistory: (origin: Origin) => string;
  readonly importedFile: string;
  readonly importedPaste: (origin: Origin) => string;
  /** A local day `YYYY-MM-DD` as "Nov 8", or "Nov 8, 2025" when it is not `thisYear`; none for anything that is not a day. */
  readonly day: (day: string | undefined, thisYear: number) => string | undefined;
  /** A local day as its month and year: "March 2024". */
  readonly month: (day: string) => string;
  readonly messages: (n: number) => string;
  /** How many facts a done import brought: "3 new facts". */
  readonly newFacts: (n: number) => string;
  readonly heldNotRead: (held: number, total: number, on: string | undefined) => string;
  readonly goneNotRead: (gone: number, total: number) => string;
  readonly inForgotten: (total: number) => string;
  readonly nothingNew: (total: number, on: string | undefined) => string;
  readonly noneKept: string;
  readonly alreadyThere: string;
  readonly notAboutYou: string;
  readonly forgotten: string;
  readonly forgottenLater: string;
  /** The progress and stop words the server makes. */
  readonly reading: string;
  readonly readingMonth: (month: string) => string;
  readonly readingParts: (done: number, of: number) => string;
  readonly tidying: string;
  readonly writingPages: string;
  readonly writingPagesOf: (done: number, of: number) => string;
  readonly pausedSoon: string;
  readonly pausedSparks: string;
  readonly done: string;
  readonly newRead: (read: number, fresh: number) => string;
  readonly broughtIn: (known: number, on: string | undefined) => string;
  readonly leadFacts: (facts: number) => string;
  readonly stoppedReading: string;
  readonly titleStopped: string;
  readonly titleDidNotFinish: string;
  readonly titlePart: string;
  readonly couldNotRead: string;
  readonly cutKeys: string;
  readonly cutSpendReached: (month: string) => string;
  readonly cutSpend: string;
  readonly cutWrong: string;
  readonly forgetting: string;
}

// 15126 as "15,126": the same digits on every device and in the server, whatever its locale.
export const countText = (n: number): string => String(Math.trunc(n)).replace(/\B(?=(\d{3})+(?!\d))/gu, ",");

const DAY = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/u;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const LONG_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

/** A day's parts, or none for anything that is not a day. */
function parts(day: string | undefined): { readonly year: number; readonly month: number; readonly date: number } | undefined {
  const found = day === undefined ? null : DAY.exec(day);
  return found === null ? undefined : { year: Number(found[1]), month: Number(found[2]), date: Number(found[3]) };
}

/** A day on the calendar as it is, with no zone in play: formatted at noon UTC, read in UTC. */
function formatted(locale: string, day: { readonly year: number; readonly month: number; readonly date: number }, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(new Date(Date.UTC(day.year, day.month - 1, day.date, 12)));
}

const EN: ImportText = {
  importingHistory: (origin) => (origin === undefined ? "Importing your history" : `Importing your ${origin} history`),
  importingFile: "Importing from a file",
  importingPaste: (origin) => (origin === undefined ? "Importing memories" : `Importing from ${origin}`),
  importedHistory: (origin) => (origin === undefined ? "Imported your history" : `Imported your ${origin} history`),
  importedFile: "Imported from a file",
  importedPaste: (origin) => (origin === undefined ? "Imported a paste" : `Imported from ${origin}`),
  day: (day, thisYear) => {
    const found = parts(day);
    if (found === undefined) {
      return undefined;
    }
    const words = `${MONTHS[found.month - 1]} ${found.date}`;
    return found.year === thisYear ? words : `${words}, ${found.year}`;
  },
  month: (day) => {
    const [year, month] = day.split("-");
    return `${LONG_MONTHS[Number(month) - 1] ?? ""} ${year ?? ""}`.trim();
  },
  messages: (n) => `${countText(n)} ${n === 1 ? "message" : "messages"}`,
  newFacts: (n) => `${countText(n)} new ${n === 1 ? "fact" : "facts"}`,
  heldNotRead: (held, total, on) =>
    `${countText(held)} of ${total === 1 ? "this message" : `these ${EN.messages(total)}`} you brought in${on === undefined ? "" : ` on ${on}`} ${held === 1 ? "was" : "were"} not read again.`,
  goneNotRead: (gone, total) =>
    `${countText(gone)} of ${total === 1 ? "this message" : `these ${EN.messages(total)}`} ${gone === 1 ? "was" : "were"} in an import you forgot, and ${gone === 1 ? "was" : "were"} not read.`,
  inForgotten: (total) => `Nothing kept. ${total === 1 ? "This message was" : `These ${EN.messages(total)} were`} in an import you forgot.`,
  nothingNew: (total, on) =>
    `Nothing new. You brought in ${total === 1 ? "this message" : `these ${EN.messages(total)}`}${on === undefined ? "" : ` on ${on}`}.`,
  noneKept: "None of its facts are kept now.",
  alreadyThere: "Nothing new. It was all there already.",
  notAboutYou: "Nothing here was about you",
  forgotten: "Forgotten. Nothing from it is kept.",
  forgottenLater: "Forgotten later",
  reading: "Reading…",
  readingMonth: (month) => `Reading ${month}`,
  readingParts: (done, of) => `Reading… ${countText(done)} of ${countText(of)} parts`,
  tidying: "Tidying facts",
  writingPages: "Writing pages",
  writingPagesOf: (done, of) => `Writing pages · ${countText(done)} of ${countText(of)}`,
  pausedSoon: "Paused, carries on soon",
  pausedSparks: "Paused until your Sparks renew",
  done: "Done",
  newRead: (read, fresh) => `${countText(read)} of ${countText(fresh)} new ${fresh === 1 ? "message" : "messages"}`,
  broughtIn: (known, on) => `${countText(known)} you brought in${on === undefined ? "" : ` on ${on}`}`,
  leadFacts: (facts) => (facts > 0 ? `${countText(facts)} new ${facts === 1 ? "fact" : "facts"}. ` : ""),
  stoppedReading: "Stopped reading",
  titleStopped: "Import stopped",
  titleDidNotFinish: "Import didn’t finish",
  titlePart: "Imported part of it",
  couldNotRead: "Couldn’t read it",
  cutKeys: "Read part of it: your Sylo couldn’t open it to finish",
  cutSpendReached: (month) => `Read as far as ${month}: this import used up its allowance`,
  cutSpend: "Read part of it: this import used up its allowance",
  cutWrong: "Read part of it: something went wrong",
  forgetting: "Forgetting…",
};

const KO: ImportText = {
  importingHistory: (origin) => (origin === undefined ? "기록 가져오는 중" : `${origin} 기록 가져오는 중`),
  importingFile: "파일에서 가져오는 중",
  importingPaste: (origin) => (origin === undefined ? "기억 가져오는 중" : `${origin}에서 가져오는 중`),
  importedHistory: (origin) => (origin === undefined ? "기록을 가져왔어요" : `${origin} 기록을 가져왔어요`),
  importedFile: "파일에서 가져왔어요",
  importedPaste: (origin) => (origin === undefined ? "붙여넣은 내용을 가져왔어요" : `${origin}에서 가져왔어요`),
  day: (day, thisYear) => {
    const found = parts(day);
    return found === undefined
      ? undefined
      : formatted("ko-KR", found, found.year === thisYear ? { month: "long", day: "numeric" } : { year: "numeric", month: "long", day: "numeric" });
  },
  month: (day) => {
    const found = parts(`${day.slice(0, 7)}-01`);
    return found === undefined ? day : formatted("ko-KR", found, { year: "numeric", month: "long" });
  },
  messages: (n) => `메시지 ${countText(n)}개`,
  newFacts: (n) => `새 사실 ${countText(n)}개`,
  heldNotRead: (held, total, on) =>
    total === 1
      ? `이 메시지는 ${on === undefined ? "" : `${on}에 `}이미 가져와서 다시 읽지 않았어요.`
      : `이 메시지 ${countText(total)}개 중 ${countText(held)}개는 ${on === undefined ? "" : `${on}에 `}이미 가져와서 다시 읽지 않았어요.`,
  goneNotRead: (gone, total) =>
    total === 1
      ? "이 메시지는 잊은 가져오기에 들어 있어서 읽지 않았어요."
      : `이 메시지 ${countText(total)}개 중 ${countText(gone)}개는 잊은 가져오기에 들어 있어서 읽지 않았어요.`,
  inForgotten: (total) => `남긴 것이 없어요. ${total === 1 ? "이 메시지는" : `이 메시지 ${countText(total)}개는`} 잊은 가져오기에 들어 있었어요.`,
  nothingNew: (total, on) =>
    `새로운 것이 없어요. ${total === 1 ? "이 메시지는" : `이 메시지 ${countText(total)}개는`} ${on === undefined ? "" : `${on}에 `}이미 가져왔어요.`,
  noneKept: "가져온 사실이 지금은 하나도 남아 있지 않아요.",
  alreadyThere: "새로운 것이 없어요. 이미 모두 있었어요.",
  notAboutYou: "나에 대한 내용이 없었어요",
  forgotten: "잊었어요. 여기서 남긴 것이 없어요.",
  forgottenLater: "나중에 잊음",
  reading: "읽는 중…",
  readingMonth: (month) => `${month} 읽는 중`,
  readingParts: (done, of) => `읽는 중… ${countText(of)}개 중 ${countText(done)}개`,
  tidying: "사실 정리 중",
  writingPages: "페이지 쓰는 중",
  writingPagesOf: (done, of) => `페이지 쓰는 중 · ${countText(of)}개 중 ${countText(done)}개`,
  pausedSoon: "일시 중지됨, 곧 이어서 해요",
  pausedSparks: "스파크가 갱신될 때까지 일시 중지됨",
  done: "완료",
  newRead: (read, fresh) => `새 메시지 ${countText(fresh)}개 중 ${countText(read)}개`,
  broughtIn: (known, on) => `${on === undefined ? "" : `${on}에 `}${countText(known)}개를 가져왔어요`,
  leadFacts: (facts) => (facts > 0 ? `새 사실 ${countText(facts)}개. ` : ""),
  stoppedReading: "읽기를 멈췄어요",
  titleStopped: "가져오기를 멈췄어요",
  titleDidNotFinish: "가져오기를 끝내지 못했어요",
  titlePart: "일부만 가져왔어요",
  couldNotRead: "읽을 수 없었어요",
  cutKeys: "일부만 읽었어요: 사일로가 끝까지 열 수 없었어요",
  cutSpendReached: (month) => `${month}까지 읽었어요: 이 가져오기의 사용량을 다 썼어요`,
  cutSpend: "일부만 읽었어요: 이 가져오기의 사용량을 다 썼어요",
  cutWrong: "일부만 읽었어요: 문제가 생겼어요",
  forgetting: "잊는 중…",
};

const ES: ImportText = {
  importingHistory: (origin) => (origin === undefined ? "Importando tu historial" : `Importando tu historial de ${origin}`),
  importingFile: "Importando desde un archivo",
  importingPaste: (origin) => (origin === undefined ? "Importando recuerdos" : `Importando desde ${origin}`),
  importedHistory: (origin) => (origin === undefined ? "Importaste tu historial" : `Importaste tu historial de ${origin}`),
  importedFile: "Importado desde un archivo",
  importedPaste: (origin) => (origin === undefined ? "Importaste un texto pegado" : `Importado desde ${origin}`),
  day: (day, thisYear) => {
    const found = parts(day);
    return found === undefined
      ? undefined
      : formatted("es-419", found, found.year === thisYear ? { month: "short", day: "numeric" } : { year: "numeric", month: "short", day: "numeric" });
  },
  month: (day) => {
    const found = parts(`${day.slice(0, 7)}-01`);
    return found === undefined ? day : formatted("es-419", found, { year: "numeric", month: "long" });
  },
  messages: (n) => `${countText(n)} ${n === 1 ? "mensaje" : "mensajes"}`,
  newFacts: (n) => `${countText(n)} ${n === 1 ? "dato nuevo" : "datos nuevos"}`,
  heldNotRead: (held, total, on) =>
    `${total === 1 ? "Este mensaje" : `${countText(held)} de estos ${ES.messages(total)}`} ya ${held === 1 ? "lo" : "los"} habías traído${on === undefined ? "" : ` el ${on}`}, así que no ${held === 1 ? "se leyó" : "se leyeron"} de nuevo.`,
  goneNotRead: (gone, total) =>
    `${total === 1 ? "Este mensaje" : `${countText(gone)} de estos ${ES.messages(total)}`} ${gone === 1 ? "estaba" : "estaban"} en una importación que olvidaste, así que no ${gone === 1 ? "se leyó" : "se leyeron"}.`,
  inForgotten: (total) => `No se guardó nada. ${total === 1 ? "Este mensaje estaba" : `Estos ${ES.messages(total)} estaban`} en una importación que olvidaste.`,
  nothingNew: (total, on) =>
    `Nada nuevo. Ya habías traído ${total === 1 ? "este mensaje" : `estos ${ES.messages(total)}`}${on === undefined ? "" : ` el ${on}`}.`,
  noneKept: "Ninguno de sus datos se conserva ahora.",
  alreadyThere: "Nada nuevo. Ya estaba todo.",
  notAboutYou: "No había nada sobre ti",
  forgotten: "Olvidado. No se conserva nada de esto.",
  forgottenLater: "Olvidado después",
  reading: "Leyendo…",
  readingMonth: (month) => `Leyendo ${month}`,
  readingParts: (done, of) => `Leyendo… ${countText(done)} de ${countText(of)} partes`,
  tidying: "Ordenando datos",
  writingPages: "Escribiendo páginas",
  writingPagesOf: (done, of) => `Escribiendo páginas · ${countText(done)} de ${countText(of)}`,
  pausedSoon: "En pausa, sigue pronto",
  pausedSparks: "En pausa hasta que se renueven tus Sparks",
  done: "Listo",
  newRead: (read, fresh) => `${countText(read)} de ${countText(fresh)} ${fresh === 1 ? "mensaje nuevo" : "mensajes nuevos"}`,
  broughtIn: (known, on) => `${countText(known)} que trajiste${on === undefined ? "" : ` el ${on}`}`,
  leadFacts: (facts) => (facts > 0 ? `${ES.newFacts(facts)}. ` : ""),
  stoppedReading: "Se detuvo la lectura",
  titleStopped: "Importación detenida",
  titleDidNotFinish: "La importación no terminó",
  titlePart: "Se importó una parte",
  couldNotRead: "No se pudo leer",
  cutKeys: "Se leyó una parte: tu Sylo no pudo abrirlo para terminar",
  cutSpendReached: (month) => `Se leyó hasta ${month}: esta importación agotó su límite`,
  cutSpend: "Se leyó una parte: esta importación agotó su límite",
  cutWrong: "Se leyó una parte: algo salió mal",
  forgetting: "Olvidando…",
};

const LANGUAGES: ReadonlyMap<string, ImportText> = new Map([
  ["ko", KO],
  ["es", ES],
]);

/** The words for a person's language (`ko`, `es`); English for none, and for any language the app has no words for. */
export function importText(language: string | undefined): ImportText {
  return (language === undefined ? undefined : LANGUAGES.get(language)) ?? EN;
}

/** The languages with words of their own: a status input names one of these (never a free string, so no word of a person's reaches it), or none for English. */
export type ImportLanguage = "ko" | "es";

/** `tag` as one of the languages with words, or none for English and for any language the app has no words for. */
export function importLanguage(tag: string | undefined): ImportLanguage | undefined {
  return tag === "ko" || tag === "es" ? tag : undefined;
}
