// A reminder, a list item or a note asked for in Korean or Spanish is read as the same ask in English is; a non-ask in either language stays refused.

import { describe, expect, it } from "vitest";
import { asksFor, holdsWriteAsk } from "./own-words.ts";

const says = (...said: string[]) => ({ said });

describe("a reminder asked for", () => {
  it.each([
    ["en", "Remind me to drink water in 2 minutes"],
    ["ko", "2분 후에 물 마시라고 알려줘"],
    ["ko", "5분 뒤에 알림 설정해줘"],
    ["ko", "내일 아침 8시에 약 먹으라고 알려 주세요"],
    ["ko", "물 마시는 거 잊지 않게 해줘"],
    ["ko", "리마인더 하나 만들어줘"],
    ["es", "Recuérdame tomar agua en 2 minutos"],
    ["es", "avisame en 2 minutos para beber agua"],
    ["es", "¿Puedes recordarme llamar a mamá a las 5?"],
    ["es", "Ponme un recordatorio mañana a las 9"],
    ["es", "No me dejes olvidar la cita"],
    ["es", "Cancela la cita y recuérdame comprar leche"],
    // biome-ignore lint/security/noSecrets: a Korean sentence the entropy check mistakes for a secret.
    ["ko", "5분 뒤 엄마한테 전화하라고 알려줘"],
    ["ko", "나한테 물 마시라고 알려줘"],
  ])("%s: %s", (_language, said) => {
    expect(asksFor("remind", says(said))).toBe(true);
    expect(holdsWriteAsk("remind", said)).toBe(true);
  });

  it.each([
    ["en", "What reminders do I have?"],
    ["en", "Don't remind me about the gym"],
    ["ko", "오늘 날씨 알려줘"],
    ["ko", "알림 설정 방법 알려줘"],
    ["ko", "알림 취소해줘"],
    ["ko", "알림 설정 해제해줘"],
    ["ko", "알림 끄지 마"],
    ["ko", "내 알림 목록 보여줘"],
    ["ko", "물 마시라고 알려주지 마"],
    ["ko", "오늘 기분이 좋아요"],
    ["es", "¿Qué recordatorios tengo?"],
    ["es", "Muéstrame mis recordatorios"],
    ["es", "Cancela el recordatorio de las 5"],
    ["es", "No me recuerdes lo del gimnasio"],
    ["es", "Borra mi recordatorio"],
    ["es", "¿Cómo pongo un recordatorio?"],
    ["es", "Hoy hace mucho calor"],
    ["es", "Ayúdame a planear mi mudanza"],
    ["en", "Cancel the reminder"],
    ["ko", "알림 설정 안 해도 돼요"],
    ["ko", "알림 설정 안해줘"],
    ["ko", "알림 설정은 필요 없어요"],
    ["ko", "알림 설정 하기 싫어요"],
    // biome-ignore lint/security/noSecrets: a Korean sentence the entropy check mistakes for a secret.
    ["ko", "엄마한테 전화하라고 알려줘"],
    ["es", "Dame el recordatorio de mañana"],
    ["es", "Envía el recordatorio a Ana"],
    ["es", "Manda un aviso a Ana"],
    ["es", "Cancélalo, no quiero el recordatorio"],
    ["es", "Elimínalo y ponme el recordatorio de ayer"],
  ])("%s non-ask: %s", (_language, said) => {
    expect(asksFor("remind", says(said))).toBe(false);
  });
});

describe("a list item asked for is no wording ask (the model decides)", () => {
  it.each([
    ["en", "Add milk to my to-do list"],
    ["ko", "할 일에 우유 사기 추가해줘"],
    ["ko", "투두 리스트에 세금 신고 넣어줘"],
    ["es", "Agrega comprar leche a mi lista de tareas"],
    ["es", "Anota en mis pendientes llamar al dentista"],
    ["es", "Pon comprar leche en mis tareas"],
  ])("%s: %s", (_language, said) => {
    expect(asksFor("todo", says(said))).toBe(false);
  });

  it.each([
    ["ko", "할 일 목록 보여줘"],
    ["ko", "할 일 삭제해줘"],
    ["ko", "오늘 할 일이 너무 많아요"],
    ["es", "¿Qué tareas tengo hoy?"],
    ["es", "Tengo muchas tareas pendientes"],
    ["es", "Borra la tarea de la leche"],
    ["es", "Pon música en mi lista"],
    ["es", "Pon mi lista de reproducción"],
  ])("%s non-ask: %s", (_language, said) => {
    expect(asksFor("todo", says(said))).toBe(false);
  });
});

describe("a note asked for", () => {
  it.each([
    ["ko", "메모해줘: 주차는 B12"],
    ["es", "Anota que el código del garaje es 4821"],
  ])("%s: %s", (_language, said) => {
    expect(asksFor("note", says(said))).toBe(true);
  });
  it.each([
    ["ko", "메모 어디 있어"],
    ["es", "Hoy fui al mercado"],
  ])("%s non-ask: %s", (_language, said) => {
    expect(asksFor("note", says(said))).toBe(false);
  });
});

describe("a reply to an offer", () => {
  it.each([
    ["ko", "네"],
    ["ko", "응, 해줘"],
    ["es", "Sí"],
    ["es", "¡Sí, por favor!"],
    ["es", "dale"],
  ])("%s yes: %s", (_language, said) => {
    expect(asksFor("remind", { said: [said], offered: { kinds: ["remind"] } })).toBe(true);
    expect(asksFor("todo", { said: [said], offered: { kinds: ["remind"] } })).toBe(false);
    expect(asksFor("remind", says(said))).toBe(false);
  });
});
