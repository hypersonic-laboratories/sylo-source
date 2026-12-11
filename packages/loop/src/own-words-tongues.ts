// The person's own words in Korean and Spanish, read as `own-words.ts` reads English: whether a message asks for a reminder, a list item or a note. Pure code over their words alone, never a model's reading and never Sylo's own words. Each reading is as narrow as the English one: a word that
// only touches the subject ("what reminders do I have", "cancel my reminder", "don't remind me", "how do I set a reminder") asks for nothing, and when a message could be read either way it is
// no ask (the model may ask again). A language the lists below do not hold reads as before.

/** The words as one comparison reads them: compatibility-folded, lower case, accents off (Hangul stays whole). */
function plain(text: string): string {
  return text.normalize("NFKC").toLocaleLowerCase().normalize("NFD").replaceAll(/\p{M}/gu, "").normalize("NFC").replaceAll(/\s+/gu, " ").trim();
}

/** A kind a message in these languages can ask for. */
export type TongueKind = "remind" | "todo" | "note";

// ---- Spanish (read on the folded text: no accents, no ñ) ----

const ES_LEAD = String.raw`(?:^|[^\p{L}])`;
const ES_ADD_VERB = String.raw`(?:pon|ponme|ponnos|crea|creame|programa|programame|configura|configurame|agrega|agregame|anade|anademe|haz|hazme|establece|fija|necesito|quiero|puedes\s+poner|puedes\s+crear|puedes\s+programar)`;
const ES_REMIND = new RegExp(
  String.raw`${ES_LEAD}(?:(?:puedes|podrias|quieres|me\s+puedes|me\s+podrias)\s+(?:recordarme|recordarnos|avisarme|avisarnos)|recuerdame|recuerdanos|recordarme|recordarnos|avisame|avisanos|notificame|alertame|` +
    String.raw`${ES_ADD_VERB}\s+(?:un|una|otro|otra)\s+(?:\p{L}+\s+)?recordatorios?|recordatorio\s*:)(?![\p{L}])`,
  "u",
);
/** "Don't let me forget": it carries its own negation, so the not-before rule below does not read it. */
const ES_FORGET = /(?:^|[^\p{L}])(?:no\s+me\s+dejes\s+(?:olvidar|que\s+olvide)|que\s+no\s+se\s+me\s+olvide|no\s+dejes\s+que\s+(?:me\s+)?olvide)(?![\p{L}])/u;
const ES_TODO_NOUN = String.raw`(?:lista\s+de\s+(?:tareas|pendientes|por\s+hacer|cosas\s+por\s+hacer)|mis\s+(?:tareas|pendientes)|(?:las\s+)?tareas|pendientes|to-?do|(?:una|otra|nueva)\s+tarea|(?:un|otro)\s+pendiente)`;
/** A bare "mi lista" names a list only after a verb that adds to one: "pon música en mi lista" is a playlist. */
const ES_TODO = new RegExp(
  String.raw`${ES_LEAD}(?:(?:agrega|agregame|anade|anademe|apunta|apuntame|anota|anotame|crea|creame)(?![\p{L}])[^.!?\n]{0,70}?(?:${ES_TODO_NOUN}|mi\s+lista)|` +
    String.raw`(?:pon|ponme|incluye|suma|mete|pasa)(?![\p{L}])[^.!?\n]{0,70}?${ES_TODO_NOUN})(?![\p{L}])`,
  "u",
);
const ES_NOTE =
  /(?:^|[^\p{L}])(?:anota|anotame|apunta|apuntame|toma\s+nota|(?:guarda|guardame|haz|hazme|crea|agrega|anade)\s+(?:una\s+)?nota|nota\s*:|recuerda\s+(?:que|esto))(?![\p{L}])/u;
/** What turns an ask into a removal or a no, when it comes before the ask's own words in the same clause. */
const ES_NOT_BEFORE =
  /(?:^|[^\p{L}])(?:no|nunca|ni|sin|(?:cancel|borr|elimin|quit|olvid|detent)\p{L}*|deja\s+de|para\s+de|como\s+(?:puedo|hago|se)|que\s+es)(?![\p{L}])/u;
const ES_CLAUSE_END = /[,;.!?]|\s(?:y|pero|luego|despues)\s/u;

function esAsks(kind: TongueKind, text: string): boolean {
  const pattern = { remind: ES_REMIND, todo: ES_TODO, note: ES_NOTE }[kind];
  if (kind === "remind" && ES_FORGET.test(text)) {
    return true;
  }
  const found = pattern.exec(text) as RegExpExecArray | null;
  if (found === null) {
    return false;
  }
  // The clause the ask is in, up to it: a "no" or a removal word there takes the ask away ("no me recuerdes", "cancela el recordatorio"); one in a later clause or after it does not.
  const clause =
    text
      .slice(0, found.index + (/^[^\p{L}]/u.test(found[0]) ? 1 : 0))
      .split(ES_CLAUSE_END)
      .at(-1) ?? "";
  return !ES_NOT_BEFORE.test(clause);
}

// ---- Korean (read as the person typed it, compatibility-folded) ----

const KO_TIME_UNIT = String.raw`\p{N}+\s*(?:분|시간|초|시)(?:\s*\p{N}+\s*분)?\s*(?:후에|뒤에|후|뒤|있다가|에|마다)`;
const KO_REMIND = new RegExp(
  // 알림 / 리마인더 with a verb that sets one ("알림 설정해줘", "리마인드 해줘"); "설정해제" is the opposite and never one.
  String.raw`(?:알림|리마인더|리마인드)\s*(?:을|를|좀|하나|도)?\s*(?:설정(?!\s*해제)|등록|추가|만들|맞춰|맞추|걸어|잡아|예약|보내|해\s*(?:줘|주|달|줄)|부탁)` +
    String.raw`|상기\s*시켜` +
    // "2분 후에 알려줘": a clock or a span of time right before the ask to be told.
    String.raw`|${KO_TIME_UNIT}[^.!?\n]{0,16}?(?:알려|말해)\s*(?:줘|주|줄|드|달)`,
  "u",
);
/** "~하라고 알려줘": tell me to do it, the usual way to ask for a reminder; "tell Mom to call" (someone else) is a send, unless a time is named. */
const KO_TOLD = /라고\s*(?:알려|말해|얘기해|이야기해)/u;
const KO_OTHER = /(?<![나저])(?:한테|에게)/u;
const KO_TIMEISH = /\p{N}\s*(?:분|시간|초|시)|내일|오늘|모레|이따|나중|아침|저녁|밤|매일|매주/u;
const KO_FORGET = /(?:잊|까먹|깜빡)[^.!?\n]{0,8}?(?:않|말)[^.!?\n]{0,6}?(?:게|도록)\s*(?:해|좀|알려)/u;
const KO_TODO = /(?:할\s*일|해야\s*할\s*일|투두|체크\s*리스트|to-?do|todo|리스트|목록)[^.!?\n]{0,40}?(?:추가|넣어|넣고|적어|써\s*줘|올려|등록|만들|저장|기록)/u;
const KO_NOTE = /(?:메모\s*(?:를|좀)?\s*(?:해|남겨|적어|저장|추가|써|기록|:)|(?:기억\s*해\s*줘|기억해\s*둬)|노트에\s*(?:적|저장|추가|써))/u;
/** Removal, a no, or a how-to question: any of them in the sentence makes it no ask. */
const KO_NOT =
  /(?:취소|삭제|지워|지우|없애|해제|끄지|꺼\s*줘|그만|중지|멈춰|중단|지\s*마|지\s*말|말아|말고|않|못|(?:^|\s)안\s*(?:해|하|돼|되|할)|필요\s*없|싫|됐|방법|어떻게|하는\s*법|뭐\s*(?:야|예요|에요)|무슨|왜|있는지)/u;

function koAsks(kind: TongueKind, text: string): boolean {
  if (kind === "remind" && KO_FORGET.test(text)) {
    return true;
  }
  const pattern = { remind: KO_REMIND, todo: KO_TODO, note: KO_NOTE }[kind];
  if (KO_NOT.test(text)) {
    return false;
  }
  return pattern.test(text) || (kind === "remind" && KO_TOLD.test(text) && (!KO_OTHER.test(text) || KO_TIMEISH.test(text)));
}

/** Whether one sentence of the person's own words asks, in Korean or Spanish, for a reminder, a list item or a note to be written. */
export function asksInTongue(kind: TongueKind, sentence: string): boolean {
  return /[\p{Script=Hangul}]/u.test(sentence) ? koAsks(kind, sentence.normalize("NFKC")) : esAsks(kind, plain(sentence));
}
