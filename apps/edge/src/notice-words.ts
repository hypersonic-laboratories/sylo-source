// The fixed words of a notification your Sylo builds in code (the card's line, a finished task, the name it goes by before the person gave one), in the
// person's language. Words the model or the person wrote (a question, a task's title, a name) are never here: they stay as they are.

/** The languages a notice has words for besides English, which stays the words the code always had. */
export type NoticeLanguage = "en" | "ko" | "es";

/** The language a tag asks for: Korean or Spanish by its primary part, English for anything else, including none. */
export function noticeLanguage(tag: string | undefined): NoticeLanguage {
  const primary = tag?.toLowerCase().split(/[-_]/u)[0];
  return primary === "ko" || primary === "es" ? primary : "en";
}

/** How an action reads in an approval's line (`sending an email to a@b.c`); each piece arrives already cut and defaulted by the caller's table entry. */
export interface ActionPhrases {
  readonly more: (first: string, rest: number) => string;
  readonly someone: string;
  readonly send: (to: string) => string;
  /** A message to one of the person's contacts. */
  readonly tell: (name: string) => string;
  readonly event: string;
  readonly addEvent: (title: string) => string;
  readonly changeEvent: (title: string) => string;
  readonly shop: string;
  readonly pay: (merchant: string, amount: string) => string;
  readonly item: string;
  readonly things: (count: number, noun: string) => string;
  readonly delete: (things: string) => string;
  readonly share: (things: string) => string;
  readonly business: string;
  readonly call: (name: string) => string;
  readonly tool: string;
  readonly use: (tool: string) => string;
  readonly code: string;
}

export interface NoticeWords {
  readonly agent: string;
  readonly needsOk: (what: string) => string;
  readonly aRoutine: string;
  readonly signIn: (site: string) => string;
  readonly signInNeeded: string;
  readonly payment: string;
  readonly vaultLogin: (op: "add" | "edit", site: string | undefined) => string;
  readonly vaultCard: (op: "add" | "edit") => string;
  readonly autonomy: string;
  readonly details: string;
  readonly takeControl: (task: string) => string;
  readonly needsYou: string;
  readonly finished: (title: string) => string;
  readonly finishedTask: string;
  readonly finishedTodo: string;
  readonly action: ActionPhrases;
  readonly coding: Readonly<Record<keyof typeof CODING_ENGLISH, string>>;
}

/** The fixed lines of a coding session's notification, by reason; the English is the key the caller passes. */
const CODING_ENGLISH = {
  waiting: "A coding session is waiting for you.",
  asking: "A coding session is asking before it uses a tool.",
  needs_computer: "A coding session needs you at your computer.",
} as const;

const EN = {
  agent: "Your Sylo",
  needsOk: (what) => `Needs your OK: ${what}`,
  aRoutine: "a routine",
  signIn: (site) => `Sign in to ${site}`,
  signInNeeded: "Sign in needed",
  payment: "Payment to approve",
  vaultLogin: (op, site) => `${op === "add" ? "Add a login to" : "Update a login in"} your Vault${site === undefined ? "" : ` for ${site}`}`,
  vaultCard: (op) => `${op === "add" ? "Add a card to" : "Update a card in"} your Vault`,
  autonomy: "Change how much your Sylo does on its own",
  details: "Your details are needed",
  takeControl: (task) => `Take control: ${task}`,
  needsYou: "Needs you",
  finished: (title) => `Finished: ${title}`,
  finishedTask: "Finished a task",
  finishedTodo: "Finished a to-do",
  coding: CODING_ENGLISH,
  action: {
    more: (first, rest) => `${first} and ${rest} more`,
    someone: "someone",
    send: (to) => `sending an email to ${to}`,
    tell: (name) => `sending a message to ${name}`,
    event: "an event",
    addEvent: (title) => `adding ${title} to your calendar`,
    changeEvent: (title) => `changing ${title} on your calendar`,
    shop: "a shop",
    pay: (merchant, amount) => `paying ${merchant} ${amount}`.trim(),
    item: "item",
    things: (count, noun) => (count === 1 ? `1 ${noun}` : `${count} ${noun}s`),
    delete: (things) => `deleting ${things}`,
    share: (things) => `sharing ${things}`,
    business: "a business",
    call: (name) => `calling ${name}`,
    tool: "an app's tool",
    use: (tool) => `using ${tool}`,
    code: "steering a coding session",
  },
} as const satisfies NoticeWords;

const KO = {
  agent: "내 사일로",
  needsOk: (what) => `확인이 필요해요: ${what}`,
  aRoutine: "루틴",
  signIn: (site) => `${site}에 로그인해 주세요`,
  signInNeeded: "로그인이 필요해요",
  payment: "승인할 결제가 있어요",
  vaultLogin: (op, site) => `금고에 로그인 ${op === "add" ? "추가" : "수정"}${site === undefined ? "" : `: ${site}`}`,
  vaultCard: (op) => `금고에 카드 ${op === "add" ? "추가" : "수정"}`,
  autonomy: "사일로가 스스로 하는 일의 범위 바꾸기",
  details: "내 정보가 필요해요",
  takeControl: (task) => `직접 제어: ${task}`,
  needsYou: "확인이 필요해요",
  finished: (title) => `완료: ${title}`,
  finishedTask: "작업을 마쳤어요",
  finishedTodo: "할 일을 마쳤어요",
  coding: {
    waiting: "코딩 세션이 기다리고 있어요.",
    asking: "코딩 세션이 도구를 쓰기 전에 확인을 구해요.",
    needs_computer: "코딩 세션 때문에 컴퓨터 앞에 계셔야 해요.",
  },
  action: {
    more: (first, rest) => `${first} 외 ${rest}명`,
    someone: "누군가",
    send: (to) => `${to}에게 이메일 보내기`,
    tell: (name) => `${name}에게 메시지 보내기`,
    event: "일정",
    addEvent: (title) => `캘린더에 ${title} 추가하기`,
    changeEvent: (title) => `캘린더의 ${title} 바꾸기`,
    shop: "가게",
    pay: (merchant, amount) => `${merchant}에 ${amount} 결제하기`.trim(),
    item: "항목",
    things: (count, noun) => `${noun} ${count}개`,
    delete: (things) => `${things} 삭제하기`,
    share: (things) => `${things} 공유하기`,
    business: "업체",
    call: (name) => `${name}에 전화하기`,
    tool: "앱 도구",
    use: (tool) => `${tool} 사용하기`,
    code: "코딩 세션 이어가기",
  },
} as const satisfies NoticeWords;

const ES = {
  agent: "Tu Sylo",
  needsOk: (what) => `Necesita tu visto bueno: ${what}`,
  aRoutine: "una rutina",
  signIn: (site) => `Inicia sesión en ${site}`,
  signInNeeded: "Falta iniciar sesión",
  payment: "Pago por aprobar",
  vaultLogin: (op, site) => `${op === "add" ? "Agregar un acceso a" : "Actualizar un acceso en"} tu Bóveda${site === undefined ? "" : ` para ${site}`}`,
  vaultCard: (op) => `${op === "add" ? "Agregar una tarjeta a" : "Actualizar una tarjeta en"} tu Bóveda`,
  autonomy: "Cambiar cuánto hace tu Sylo por su cuenta",
  details: "Hacen falta tus datos",
  takeControl: (task) => `Tomar el control: ${task}`,
  needsYou: "Te necesita",
  finished: (title) => `Listo: ${title}`,
  finishedTask: "Terminó una tarea",
  finishedTodo: "Terminó un pendiente",
  coding: {
    waiting: "Una sesión de código te está esperando.",
    asking: "Una sesión de código te pide permiso antes de usar una herramienta.",
    needs_computer: "Una sesión de código te necesita en tu computadora.",
  },
  action: {
    more: (first, rest) => `${first} y ${rest} más`,
    someone: "alguien",
    send: (to) => `enviar un correo a ${to}`,
    tell: (name) => `enviar un mensaje a ${name}`,
    event: "un evento",
    addEvent: (title) => `agregar ${title} a tu calendario`,
    changeEvent: (title) => `cambiar ${title} en tu calendario`,
    shop: "una tienda",
    pay: (merchant, amount) => `pagar ${amount} a ${merchant}`.trim(),
    item: "elemento",
    things: (count, noun) => `${noun} (${count})`,
    delete: (things) => `eliminar ${things}`,
    share: (things) => `compartir ${things}`,
    business: "un negocio",
    call: (name) => `llamar a ${name}`,
    tool: "una herramienta de una app",
    use: (tool) => `usar ${tool}`,
    code: "dirigir una sesión de código",
  },
} as const satisfies NoticeWords;

const TABLE = { en: EN, ko: KO, es: ES } as const satisfies Record<NoticeLanguage, NoticeWords>;

/** The words for a tag; English for none, so a default-mode notice is the text it always was. */
export function noticeWords(tag: string | undefined): NoticeWords {
  return TABLE[noticeLanguage(tag)];
}

/** A coding session's fixed English line in the person's language; any other text stays as it is. */
export function codingNotice(text: string, tag: string | undefined): string {
  const words = noticeWords(tag);
  const key = (Object.keys(CODING_ENGLISH) as (keyof typeof CODING_ENGLISH)[]).find((each) => CODING_ENGLISH[each] === text);
  return key === undefined ? text : words.coding[key];
}
