// The words code writes itself in the daily plan, the Heads-up and the morning brief, in the language the person reads. English is the text as it always was; the
// other two (Korean, Spanish) are tables beside it. A tag that names no table is English, so a language not held, and the default mode, change nothing.

export type Voice = "en" | "ko" | "es";

/** The table for a language tag ("ko", "es-MX", "ko-KR"): its primary language when it has a table, else English. */
export function voiceOf(tag: string | undefined): Voice {
  const primary = tag?.toLowerCase().split(/[-_]/u)[0];
  return primary === "ko" || primary === "es" ? primary : "en";
}

/** What the day plan and the week page say in code's own words. Weekdays run Sunday to Saturday, months January to December. */
export interface PlanWords {
  readonly weekdays: readonly string[];
  readonly weekdaysShort: readonly string[];
  readonly months: readonly string[];
  readonly day: (weekday: string, number: number, month: string) => string;
  readonly week: (number: number, month: string) => string;
  readonly events: (n: number) => string;
  readonly overlaps: (n: number) => string;
  readonly moreOverlaps: (n: number) => string;
  readonly overlapOne: (at: string) => string;
  readonly overlapMany: (n: number, at: string) => string;
  readonly overlapHead: (a: string, b: string, at: string, more: number) => string;
  readonly overlapsWith: (title: string) => string;
  readonly anEvent: string;
  readonly allDay: string;
  readonly range: (from: string, to: string) => string;
  readonly lasting: (minutes: number) => string;
  readonly dayCell: (weekday: string, number: number) => string;
  readonly eventsOn: (n: number, titles: string, rest: number) => string;
  readonly nothingOn: string;
  readonly labels: Readonly<
    Record<
      | "onToday"
      | "free"
      | "weather"
      | "todo"
      | "events"
      | "busiest"
      | "clear"
      | "headsUp"
      | "tryAsking"
      | "top"
      | "alsoToday"
      | "thisWeek"
      | "dayCol"
      | "whatsOn"
      | "theWeek",
      string
    >
  >;
}

const ENGLISH_PLAN: PlanWords = {
  weekdays: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
  weekdaysShort: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  months: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  day: (weekday, number, month) => `${weekday} ${number} ${month}`,
  week: (number, month) => `Week of ${number} ${month}`,
  events: (n) => `${n} ${n === 1 ? "event" : "events"}`,
  overlaps: (n) => `${n} ${n === 1 ? "overlap" : "overlaps"}`,
  moreOverlaps: (n) => `${n} ${n === 1 ? "more overlap" : "more overlaps"}`,
  overlapOne: (at) => `Two overlap at ${at}`,
  overlapMany: (n, at) => `${n} overlaps, the first at ${at}`,
  overlapHead: (a, b, at, more) => `${a} and ${b} overlap at ${at}${more > 0 ? `, and ${more} ${more === 1 ? "more overlap" : "more overlaps"}` : ""}`,
  overlapsWith: (title) => `Overlaps ${title}`,
  anEvent: "an event",
  allDay: "All day",
  range: (from, to) => `${from} to ${to}`,
  lasting: (minutes) => {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours === 0) {
      return `${rest}m`;
    }
    return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
  },
  dayCell: (weekday, number) => `${weekday} ${number}`,
  eventsOn: (n, titles, rest) => `${n} ${n === 1 ? "event" : "events"}: ${titles}${rest > 0 ? ` +${rest}` : ""}`,
  nothingOn: "Nothing on",
  labels: {
    onToday: "On today",
    free: "Free",
    weather: "Weather",
    todo: "To do",
    events: "Events",
    busiest: "Busiest",
    clear: "Clear",
    headsUp: "Heads up",
    tryAsking: "Try asking",
    top: "Top of the list",
    alsoToday: "Also today",
    thisWeek: "This week",
    dayCol: "Day",
    whatsOn: "What's on",
    theWeek: "The week",
  },
};

const KOREAN_PLAN: PlanWords = {
  weekdays: ["일요일", "월요일", "화요일", "수요일", "목요일", "금요일", "토요일"],
  weekdaysShort: ["일", "월", "화", "수", "목", "금", "토"],
  months: ["1월", "2월", "3월", "4월", "5월", "6월", "7월", "8월", "9월", "10월", "11월", "12월"],
  day: (weekday, number, month) => `${month} ${number}일 ${weekday}`,
  week: (number, month) => `${month} ${number}일 주`,
  events: (n) => `일정 ${n}개`,
  overlaps: (n) => `겹침 ${n}건`,
  moreOverlaps: (n) => `겹침 ${n}건 더`,
  overlapOne: (at) => `${at}에 두 일정이 겹쳐요`,
  overlapMany: (n, at) => `겹침 ${n}건, 첫 번째는 ${at}`,
  overlapHead: (a, b, at, more) => `${a}, ${b} 일정이 ${at}에 겹쳐요${more > 0 ? `. 겹침 ${more}건 더 있어요` : ""}`,
  overlapsWith: (title) => `겹치는 일정: ${title}`,
  anEvent: "일정",
  allDay: "종일",
  range: (from, to) => `${from}~${to}`,
  lasting: (minutes) => {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours === 0) {
      return `${rest}분`;
    }
    return rest === 0 ? `${hours}시간` : `${hours}시간 ${rest}분`;
  },
  dayCell: (weekday, number) => `${number}일 (${weekday})`,
  eventsOn: (n, titles, rest) => `일정 ${n}개: ${titles}${rest > 0 ? ` +${rest}` : ""}`,
  nothingOn: "일정 없음",
  labels: {
    onToday: "오늘 일정",
    free: "여유",
    weather: "날씨",
    todo: "할 일",
    events: "일정",
    busiest: "가장 바쁜 날",
    clear: "비는 날",
    headsUp: "미리 알려요",
    tryAsking: "이렇게 물어보세요",
    top: "먼저 할 일",
    alsoToday: "오늘 더",
    thisWeek: "이번 주",
    dayCol: "요일",
    whatsOn: "일정",
    theWeek: "이번 주",
  },
};

const SPANISH_PLAN: PlanWords = {
  weekdays: ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"],
  weekdaysShort: ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"],
  months: ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"],
  day: (weekday, number, month) => `${weekday} ${number} ${month}`,
  week: (number, month) => `Semana del ${number} ${month}`,
  events: (n) => `${n} ${n === 1 ? "evento" : "eventos"}`,
  overlaps: (n) => `${n} ${n === 1 ? "choque" : "choques"}`,
  moreOverlaps: (n) => `${n} ${n === 1 ? "choque más" : "choques más"}`,
  overlapOne: (at) => `Dos eventos chocan a las ${at}`,
  overlapMany: (n, at) => `${n} choques, el primero a las ${at}`,
  overlapHead: (a, b, at, more) => `${a} y ${b} chocan a las ${at}${more > 0 ? `, y ${more} ${more === 1 ? "choque más" : "choques más"}` : ""}`,
  overlapsWith: (title) => `Choca con ${title}`,
  anEvent: "un evento",
  allDay: "Todo el día",
  range: (from, to) => `${from} a ${to}`,
  lasting: (minutes) => {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours === 0) {
      return `${rest} min`;
    }
    return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
  },
  dayCell: (weekday, number) => `${weekday} ${number}`,
  eventsOn: (n, titles, rest) => `${n} ${n === 1 ? "evento" : "eventos"}: ${titles}${rest > 0 ? ` +${rest}` : ""}`,
  nothingOn: "Nada programado",
  labels: {
    onToday: "Hoy",
    free: "Libre",
    weather: "Clima",
    todo: "Pendientes",
    events: "Eventos",
    busiest: "Más cargado",
    clear: "Día libre",
    headsUp: "Ojo",
    tryAsking: "Prueba pedirme",
    top: "Lo primero",
    alsoToday: "También hoy",
    thisWeek: "Esta semana",
    dayCol: "Día",
    whatsOn: "Agenda",
    theWeek: "La semana",
  },
};

const PLAN: Readonly<Record<Voice, PlanWords>> = { en: ENGLISH_PLAN, ko: KOREAN_PLAN, es: SPANISH_PLAN };

export const planWords = (tag: string | undefined): PlanWords => PLAN[voiceOf(tag)];

/** What a Heads-up list and a brief slot say in code's own words. */
export interface LookWords {
  readonly noteLabel: string;
  readonly todoLabel: string;
  readonly reminderLabel: string;
  readonly noteNow: string;
  /** A label and the words of the thing: how code tells a changed source. */
  readonly changed: (label: string, text: string) => string;
  readonly leadOne: string;
  readonly leadMany: string;
  readonly headDay: (date: string) => string;
  readonly headWeek: string;
  readonly headMonth: string;
  readonly noPlace: string;
  readonly noForecast: string;
}

const ENGLISH_LOOK: LookWords = {
  noteLabel: "Your note",
  todoLabel: "Your to-do",
  reminderLabel: "Your reminder",
  noteNow: "Your note now says",
  changed: (label, text) => `${label}: ${text}`,
  leadOne: "Since my last message you changed this:",
  leadMany: "Since my last message you changed these:",
  headDay: (date) => `Your day, ${date}.`,
  headWeek: "Your week ahead.",
  headMonth: "Your month ahead.",
  noPlace: "Add where you live for weather.",
  noForecast: "The weather isn't available right now.",
};

const KOREAN_LOOK: LookWords = {
  noteLabel: "내 메모",
  todoLabel: "내 할 일",
  reminderLabel: "내 알림",
  noteNow: "바뀐 내 메모",
  changed: (label, text) => `${label}: ${text}`,
  leadOne: "지난 메시지 이후에 이걸 바꾸셨어요:",
  leadMany: "지난 메시지 이후에 이것들을 바꾸셨어요:",
  headDay: (date) => `오늘 하루, ${date}.`,
  headWeek: "이번 주 일정이에요.",
  headMonth: "이번 달 일정이에요.",
  noPlace: "날씨를 보려면 사는 곳을 알려 주세요.",
  noForecast: "지금은 날씨를 불러올 수 없어요.",
};

const SPANISH_LOOK: LookWords = {
  noteLabel: "Tu nota",
  todoLabel: "Tu pendiente",
  reminderLabel: "Tu recordatorio",
  noteNow: "Tu nota ahora dice",
  changed: (label, text) => `${label}: ${text}`,
  leadOne: "Desde mi último mensaje cambiaste esto:",
  leadMany: "Desde mi último mensaje cambiaste esto:",
  headDay: (date) => `Tu día, ${date}.`,
  headWeek: "Tu semana.",
  headMonth: "Tu mes.",
  noPlace: "Dime dónde vives para mostrarte el clima.",
  noForecast: "El clima no está disponible ahora.",
};

const LOOK: Readonly<Record<Voice, LookWords>> = { en: ENGLISH_LOOK, ko: KOREAN_LOOK, es: SPANISH_LOOK };

export const lookWords = (tag: string | undefined): LookWords => LOOK[voiceOf(tag)];

/** The acts a heads-up item may suggest, which the model names and code words: draft a reply, pay, remind at a time, keep it, ask for another. */
export const HEADS_UP_ACTS = ["draft", "pay", "remind", "keep", "ask"] as const;
export type HeadsUpAct = (typeof HEADS_UP_ACTS)[number];

/** What an act's button says and what a tap on it sends, from the few facts code holds of the item (the name, the amount, the time as the person reads it). */
export interface HeadsUpFacts {
  readonly who?: string;
  readonly amount?: string;
  readonly at?: string;
}

/** The words of the heads-up card that code writes: the buttons, the deadline line, and the line of a to-do or reminder coming due. */
export interface HeadsUpWords {
  readonly later: string;
  readonly laterSent: (title: string) => string;
  readonly by: (clock: string) => string;
  readonly act: Readonly<Record<HeadsUpAct, (facts: HeadsUpFacts) => string>>;
  readonly due: (clock: string, text: string) => string;
}

const HEADS_UP: Readonly<Record<Voice, HeadsUpWords>> = {
  en: {
    later: "Not now",
    laterSent: (title) => `Not now: ${title}`,
    by: (clock) => `by ${clock}`,
    act: {
      draft: ({ who }) => (who === undefined ? "Draft a reply" : `Draft a reply to ${who}`),
      pay: ({ amount }) => (amount === undefined ? "Pay it" : `Pay ${amount}`),
      remind: ({ at }) => (at === undefined ? "Remind me later" : `Remind me at ${at}`),
      keep: () => "Keep it",
      ask: ({ who }) => (who === undefined ? "Ask for another time" : `Ask ${who} for another time`),
    },
    due: (clock, text) => `Due at ${clock}: ${text}`,
  },
  ko: {
    later: "나중에",
    laterSent: (title) => `나중에 할게요: ${title}`,
    by: (clock) => `${clock}까지`,
    act: {
      draft: ({ who }) => (who === undefined ? "답장 쓰기" : `${who}에게 답장 쓰기`),
      pay: ({ amount }) => (amount === undefined ? "내기" : `${amount} 내기`),
      remind: ({ at }) => (at === undefined ? "나중에 알려줘요" : `${at}에 알려줘요`),
      keep: () => "그대로 두기",
      ask: ({ who }) => (who === undefined ? "다른 시간 묻기" : `${who}에게 다른 시간 묻기`),
    },
    due: (clock, text) => `${clock}까지: ${text}`,
  },
  es: {
    later: "Ahora no",
    laterSent: (title) => `Ahora no: ${title}`,
    by: (clock) => `antes de ${clock}`,
    act: {
      draft: ({ who }) => (who === undefined ? "Redactar una respuesta" : `Redactar una respuesta a ${who}`),
      pay: ({ amount }) => (amount === undefined ? "Pagarlo" : `Pagar ${amount}`),
      remind: ({ at }) => (at === undefined ? "Recuérdamelo más tarde" : `Recuérdamelo a las ${at}`),
      keep: () => "Dejarlo así",
      ask: ({ who }) => (who === undefined ? "Pedir otra hora" : `Pedirle otra hora a ${who}`),
    },
    due: (clock, text) => `Vence a las ${clock}: ${text}`,
  },
};

export const headsUpWords = (tag: string | undefined): HeadsUpWords => HEADS_UP[voiceOf(tag)];

/** What the weather card says in words of its own. */
export interface BriefWords {
  readonly now: string;
  readonly hour: (hour: number) => string;
  readonly month: (low: number, high: number, unit: string, wet: number, days: number) => string;
}

const hour12 = (hour: number): number => (hour % 12 === 0 ? 12 : hour % 12);

const BRIEF: Readonly<Record<Voice, BriefWords>> = {
  en: {
    now: "Now",
    hour: (hour) => `${hour12(hour)} ${hour < 12 ? "am" : "pm"}`,
    month: (low, high, unit, wet, days) =>
      `${days === 1 ? "Today" : `Next ${days} days`}: ${low} to ${high}°${unit}, ${wet === 0 ? "dry" : `rain likely on ${wet}`}`,
  },
  ko: {
    now: "지금",
    hour: (hour) => `${hour < 12 ? "오전" : "오후"} ${hour12(hour)}시`,
    month: (low, high, unit, wet, days) =>
      `${days === 1 ? "오늘" : `앞으로 ${days}일`}: ${low}~${high}°${unit}, ${wet === 0 ? "비 소식 없어요" : `${wet}일은 비가 올 것 같아요`}`,
  },
  es: {
    now: "Ahora",
    hour: (hour) => `${hour12(hour)} ${hour < 12 ? "a. m." : "p. m."}`,
    month: (low, high, unit, wet, days) =>
      `${days === 1 ? "Hoy" : `Próximos ${days} días`}: ${low} a ${high}°${unit}, ${wet === 0 ? "sin lluvia" : `probable lluvia en ${wet}`}`,
  },
};

export const briefWords = (tag: string | undefined): BriefWords => BRIEF[voiceOf(tag)];
