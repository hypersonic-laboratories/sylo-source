// The fixed words code says when it carried an act of the person's own (a reminder or a list item set, a note saved, a removal or a change done), in Korean and Spanish. English is
// the text `code-reply.ts` always said and stays there: a tag that names no table here is English, so the default mode and a language not held change nothing. Fixed copy: the
// person's own words, a number or a title are variables, never inflected here (Korean is phrased so each one reads right).
import { voiceOf } from "./proactive-words.ts";

/** The full stop after a quoted note, left out when the note already ends in one (no `B12.".`). */
export function closing(text: string): string {
  return /[.!?…。]$/u.test(text) ? "" : ".";
}

/** What a which-one list is of. */
export type Listed = "remind" | "todo" | "note";

type Kind = "remind" | "todo" | "note" | "ordinary" | "doc" | "run" | "watch" | "remove" | "edit";

export interface ConfirmWords {
  /** "화요일 17일" style day and clock of an instant on the clock of a zone, through Intl in the language. */
  readonly when: (at: number, zone: string | undefined) => { readonly day: string; readonly time: string };
  readonly remind: (day: string, time: string, zone: string, text: string, already: boolean) => string;
  /** Said after a reminder set or moved against something they have told their Sylo: their line, and that another time moves it. */
  readonly against: (line: string) => string;
  readonly todo: (text: string, already: boolean) => string;
  readonly noteAlready: () => string;
  readonly noteSaved: (isPrivate: boolean, near: boolean) => string;
  readonly ordinary: (note: number, already: boolean) => string;
  readonly doc: (title: string, already: boolean) => string;
  readonly run: (title: string, already: boolean) => string;
  readonly watch: (title: string, already: boolean) => string;
  /** The words a refusal opens with, by kind. */
  readonly notDone: Readonly<Record<Kind, string>>;
  /** Why a write was not made, by the refusal's code; a reminder's own where the kind changes it. */
  readonly reasons: Readonly<Record<string, string>>;
  readonly remindReasons: Readonly<Record<string, string>>;
  /** Asked whole when a reminder names no time and nothing to remind of; its example is an ask for a reminder in full. */
  readonly askWhatAndWhen: string;
  readonly fallbackReason: string;
  readonly notNamed: string;
  readonly editDeclined: string;
  readonly removalDeclined: string;
  readonly noteGone: string;
  readonly noteRemoved: (note: number) => string;
  readonly notesRemoved: (count: number, numbers: string) => string;
  readonly remindersCancelled: (count: number) => string;
  readonly todosRemoved: (count: number) => string;
  readonly remindGone: string;
  readonly todoGone: string;
  readonly remindCancelled: (text: string) => string;
  readonly todoRemoved: (text: string) => string;
  readonly editedGone: string;
  readonly noteChanged: (isPrivate: boolean, text: string) => string;
  readonly todoChanged: (text: string) => string;
  readonly lead: (what: Listed, matched: boolean) => string;
  readonly editTail: string;
  readonly removeTail: (what: Listed) => string;
  readonly noneKept: Readonly<Record<Listed, string>>;
  readonly noneAt: (at: string) => string;
  readonly noneBeside: (count: number) => string;
  readonly privateNote: (day: string | undefined) => string;
  readonly askWhichNote: string;
  readonly askNote: (numbers: string[]) => string;
  readonly askOne: (what: Listed, text: string) => string;
  readonly askAll: (what: Listed, count: number) => string;
  readonly remindMoved: (text: string, day: string, time: string, zone: string) => string;
}

/** The clock of an instant in `locale`: the hour alone on the hour where the language says it so, else hours and minutes. */
function stamp(locale: string, at: number, zone: string | undefined, hourOnly: boolean): { day: string; time: string } {
  const zoned = (): string => {
    try {
      new Intl.DateTimeFormat(locale, { timeZone: zone });
      return zone ?? "UTC";
    } catch {
      return "UTC";
    }
  };
  const timeZone = zoned();
  const date = new Date(at);
  const day = new Intl.DateTimeFormat(locale, { timeZone, weekday: "long", day: "numeric", month: "long" }).format(date).replace(",", "");
  const onTheHour = new Intl.DateTimeFormat(locale, { timeZone, minute: "numeric" }).format(date) === "0";
  const time = new Intl.DateTimeFormat(
    locale,
    hourOnly && onTheHour
      ? { timeZone, hour: "numeric" }
      : { timeZone, hour: "numeric", minute: "2-digit", ...(hourOnly ? {} : { hourCycle: "h23" as const }) },
  ).format(date);
  return { day, time };
}

// A function, not a constant: module scope is shared by every Durable Object in the isolate.
function korean(): ConfirmWords {
  return {
    when: (at, zone) => stamp("ko-KR", at, zone, true),
    remind: (day, time, zone, text, already) =>
      already ? `이미 있는 미리 알림이에요: "${text}", ${day} ${time}${zone}.` : `${day} ${time}${zone}에 미리 알림을 설정했어요: "${text}".`,
    against: (line) => `이렇게 알고 있어요: "${line}". 다른 시간을 말씀해 주시면 옮길게요.`,
    todo: (text, already) => (already ? `이미 목록에 있어요: "${text}".` : `목록에 추가했어요: "${text}".`),
    noteAlready: () => "이미 저장돼 있어요.",
    noteSaved: (isPrivate, near) => {
      const saved = isPrivate ? "저장했어요. 비공개로 유지돼요." : "저장했어요.";
      return near ? `${saved} 비슷한 다른 메모가 있지만 둘 다 보관돼요.` : saved;
    },
    ordinary: (note, already) => (already ? `메모 #${note}번은 이미 일반 메모예요.` : `메모 #${note}번은 이제 일반 메모예요.`),
    doc: (title, already) => `이번 주가 ${already ? "이미 " : ""}한 페이지에 정리돼 있어요: "${title}".`,
    run: (title, already) => (already ? `이미 실행 중이에요: ${title}.` : `시작했어요: ${title}, 지금 실행 중이에요.`),
    watch: (title, already) => (already ? `"${title}" 감시는 이미 카드에 있거나 실행 중이에요.` : `"${title}" 감시가 카드에 있어요. 직접 서명하면 시작돼요.`),
    notDone: {
      remind: "설정하지 못했어요",
      todo: "추가하지 못했어요",
      note: "저장하지 못했어요",
      ordinary: "변경하지 못했어요",
      doc: "아직 페이지가 없어요",
      run: "시작하지 못했어요",
      watch: "감시가 설정되지 않았어요",
      remove: "삭제하지 못했어요",
      edit: "변경하지 못했어요",
    },
    reasons: {
      same_note: "이미 가지고 있는 메모와 같아요.",
      own_state: "메모에 넣을 수 없는 내용이에요.",
      may_replace: "이미 가지고 있는 메모를 대체할 수도 있어요.",
      sensitive_not_yours: "이 대화에서 직접 요청할 때만 표시를 뺄 수 있어요.",
      limit_reached: "지금은 더 만들 수 없어요.",
      unavailable: "지금은 할 수 없어요.",
      time_passed: "오늘은 이미 지난 시간이에요. 시간을 말씀해 주시면 설정할게요.",
    },
    remindReasons: { invalid_flag_value: "그 시간으로는 설정할 수 없어요. 내일 오전 9시처럼 앞으로 다가올 날짜와 시간을 말씀해 주세요." },
    // biome-ignore lint/security/noSecrets: a Korean sentence, read as a high-entropy string.
    askWhatAndWhen: "무엇을 언제 알려 드릴까요? 예: 내일 오전 9시에 치과에 전화하라고 알려 줘.",
    fallbackReason: "한 번 더 말씀해 주세요. 다시 해 볼게요.",
    notNamed: "변경하지 않았어요: 말씀에 대상이 없었어요.",
    editDeclined: "알겠어요, 아무것도 변경하지 않았어요.",
    removalDeclined: "알겠어요, 아무것도 삭제하지 않았어요.",
    noteGone: "그 메모는 이미 없어졌어요.",
    noteRemoved: (note) => `메모 #${note}번을 삭제했어요.`,
    notesRemoved: (count, numbers) => `메모 ${count}개를 삭제했어요: ${numbers}.`,
    remindersCancelled: (count) => `미리 알림 ${count}개를 모두 취소했어요.`,
    todosRemoved: (count) => `목록에서 ${count}개를 모두 삭제했어요.`,
    remindGone: "그 미리 알림은 이미 없어졌어요.",
    todoGone: "그 항목은 이미 목록에서 빠져 있어요.",
    remindCancelled: (text) => `미리 알림을 취소했어요: "${text}".`,
    todoRemoved: (text) => `목록에서 삭제했어요: "${text}".`,
    editedGone: "이미 없어서 변경한 것이 없어요.",
    noteChanged: (isPrivate, text) => (isPrivate ? "바뀌었어요." : `내용이 이제 이래요: "${text}"${closing(text)}`),
    todoChanged: (text) => `목록 항목을 이렇게 바꿨어요: "${text}".`,
    lead: (what, matched) => {
      const noun = { remind: "미리 알림", todo: "목록 항목", note: "메모" }[what];
      return matched ? `어떤 ${noun}을(를) 말씀하시는 건가요?` : `그 말에 맞는 ${noun}이(가) 없어요. 어떤 걸 말씀하시는 건가요?`;
    },
    editTail: "아직 아무것도 변경하지 않았어요. 번호로 답해 주세요.",
    removeTail: (what) => (what === "note" ? "번호로 답해 주세요." : "번호로 답하시거나, 전부 지우려면 '전부'라고 말씀해 주세요."),
    noneKept: { remind: "미리 알림이 없어요.", todo: "지금 목록에 아무것도 없어요.", note: "메모가 없어요." },
    noneAt: (at) => `변경하지 않았어요: ${at}에 미리 알림이 없어요.`,
    noneBeside: (count) => `직접 만든 할 일이 없어서 지울 것이 없어요. 목록에는 ${count}개가 더 보이는데(미리 알림이나 첫 단계), 그대로 둘게요.`,
    privateNote: (day) => (day === undefined ? "비공개 메모" : `${day}에 쓴 비공개 메모`),
    askWhichNote: "어떤 메모를 말씀하시는 건가요?",
    askNote: (numbers) =>
      numbers.length === 1 ? `메모 ${numbers.join("")}번을 삭제할까요?` : `메모 ${numbers.length}개(${numbers.join(", ")})를 모두 삭제할까요?`,
    askOne: (what, text) => (what === "remind" ? `미리 알림 "${text}"을(를) 취소할까요?` : `"${text}"을(를) 목록에서 삭제할까요?`),
    askAll: (what, count) => (what === "remind" ? `미리 알림 ${count}개를 모두 취소할까요?` : `목록의 ${count}개를 모두 삭제할까요?`),
    remindMoved: (text, day, time, zone) => `미리 알림 "${text}"을(를) ${day} ${time}${zone}(으)로 옮겼어요.`,
  };
}

// A function, not a constant: module scope is shared by every Durable Object in the isolate.
function spanish(): ConfirmWords {
  return {
    when: (at, zone) => stamp("es-ES", at, zone, false),
    remind: (day, time, zone, text, already) =>
      already
        ? `Ya tienes ese recordatorio: "${text}", ${day} a las ${time}${zone}.`
        : `Recordatorio programado para el ${day} a las ${time}${zone}: "${text}".`,
    against: (line) => `Tengo esto de ti: "${line}". Dime otra hora y lo muevo.`,
    todo: (text, already) => (already ? `Eso ya está en tu lista: "${text}".` : `Añadido a tu lista: "${text}".`),
    noteAlready: () => "Ya está guardado.",
    noteSaved: (isPrivate, near) => {
      const saved = isPrivate ? "Guardado. Se mantiene privado." : "Guardado.";
      return near ? `${saved} Otra nota tuya es muy parecida, y se guardan las dos.` : saved;
    },
    ordinary: (note, already) => (already ? `La nota #${note} ya es una nota normal.` : `La nota #${note} ahora es una nota normal.`),
    doc: (title, already) => `Tu semana ${already ? "ya " : ""}está en una sola página: "${title}".`,
    run: (title, already) => (already ? `Ya está en marcha: ${title}.` : `Empezado: ${title} se está ejecutando ahora.`),
    watch: (title, already) =>
      already
        ? `Ya hay una vigilancia sobre "${title}" en su tarjeta o en marcha.`
        : `La vigilancia sobre "${title}" está en su tarjeta: empieza cuando la firmes.`,
    notDone: {
      remind: "No programado",
      todo: "No añadido",
      note: "No guardado",
      ordinary: "No cambiado",
      doc: "Aún no hay página",
      run: "No empezado",
      watch: "No hay ninguna vigilancia",
      remove: "No eliminado",
      edit: "No cambiado",
    },
    reasons: {
      same_note: "Coincide con una nota que ya tienes.",
      own_state: "Una nota no puede contener eso.",
      may_replace: "Podría reemplazar una nota que ya tienes.",
      sensitive_not_yours: "La marca solo se quita cuando lo pides en este chat.",
      limit_reached: "Ya no caben más ahora mismo.",
      unavailable: "No se puede hacer ahora mismo.",
      time_passed: "Esa hora ya pasó hoy. Dime una hora y lo programo.",
    },
    remindReasons: { invalid_flag_value: "No se puede programar para esa hora. Dime un día y una hora que aún no hayan pasado, como mañana a las 9." },
    askWhatAndWhen: "¿Qué te recuerdo y cuándo? Por ejemplo: recuérdame llamar al dentista mañana a las 9.",
    fallbackReason: "Dímelo otra vez y lo intento de nuevo.",
    notNamed: "No cambiado: tus palabras no indicaban cuál.",
    editDeclined: "Vale, no se cambia nada.",
    removalDeclined: "Vale, no se elimina nada.",
    noteGone: "Esa nota ya no estaba.",
    noteRemoved: (note) => `Nota #${note} eliminada.`,
    notesRemoved: (count, numbers) => `${count} notas eliminadas: ${numbers}.`,
    remindersCancelled: (count) => `Cancelados los ${count} recordatorios.`,
    todosRemoved: (count) => `Eliminados los ${count} elementos de tu lista.`,
    remindGone: "Ese recordatorio ya no estaba.",
    todoGone: "Ese elemento ya no estaba en tu lista.",
    remindCancelled: (text) => `Recordatorio cancelado: "${text}".`,
    todoRemoved: (text) => `Eliminado de tu lista: "${text}".`,
    editedGone: "Ya no está, así que no se cambia nada.",
    noteChanged: (isPrivate, text) => (isPrivate ? "Cambiado. Se mantiene privado." : `Ahora dice: "${text}"${closing(text)}`),
    todoChanged: (text) => `Elemento de tu lista cambiado a: "${text}".`,
    lead: (what, matched) => {
      const noun = { remind: "recordatorios", todo: "elementos de la lista", note: "notas" }[what];
      const one = { remind: "recordatorio", todo: "elemento", note: "nota" }[what];
      return matched ? `¿A qué ${one} te refieres?` : `Ninguno de tus ${noun} coincide con eso. ¿A cuál te refieres?`;
    },
    editTail: "Aún no se ha cambiado nada. Responde con su número.",
    removeTail: (what) => (what === "note" ? "Responde con su número." : "Responde con su número, o di todos para quitarlos todos."),
    noneKept: { remind: "No tienes recordatorios.", todo: "No hay nada en tu lista ahora mismo.", note: "No tienes notas." },
    noneAt: (at) => `No cambiado: no hay ningún recordatorio a las ${at}.`,
    noneBeside: (count) =>
      `No tienes tareas propias que quitar. Tu lista muestra ${count} ${count === 1 ? "cosa más" : "cosas más"} (recordatorios o primeros pasos), que se quedan.`,
    privateNote: (day) => (day === undefined ? "una nota privada" : `una nota privada del ${day}`),
    askWhichNote: "¿A qué nota te refieres?",
    askNote: (numbers) => (numbers.length === 1 ? `¿Eliminar la nota ${numbers.join("")}?` : `¿Eliminar las ${numbers.length} notas (${numbers.join(", ")})?`),
    askOne: (what, text) => (what === "remind" ? `¿Cancelar tu recordatorio "${text}"?` : `¿Quitar "${text}" de tu lista?`),
    askAll: (what, count) => (what === "remind" ? `¿Cancelar los ${count} recordatorios?` : `¿Quitar los ${count} elementos de tu lista?`),
    remindMoved: (text, day, time, zone) => `Recordatorio "${text}" movido al ${day} a las ${time}${zone}.`,
  };
}

/** The words for a language tag ("ko", "es-MX"); undefined for English and for any language not held, which `code-reply.ts` says in its own text. */
export function confirmWordsFor(tag: string | undefined): ConfirmWords | undefined {
  const voice = voiceOf(tag);
  if (voice === "ko") {
    return korean();
  }
  return voice === "es" ? spanish() : undefined;
}
