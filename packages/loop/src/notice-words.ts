// biome-ignore-all lint/security/noSecrets: Korean and Spanish words of the chat, not secrets.
// The lines your Sylo says on its own when a turn or a task ends without answering, in the language the person reads. English is the text as it always was
// (`NOTICES`, `RUN_NOTICES`, `CLOSING_LINES`); Korean and Spanish are tables here, so a language not held, and the default mode, change nothing.
import type { ModelProblemKind } from "@sylo/protocol/client/model";
import type { Notice } from "./checkpoint.ts";
import { type Voice, voiceOf } from "./proactive-words.ts";

export type ClosingKind = "done" | "person" | "signin_declined" | "payment_declined" | "handover_lapsed" | "browser_gone";

export interface NoticeWords {
  /** What a turn says (`NOTICES`). */
  readonly turn: Readonly<Record<Notice, string>>;
  /** What a task says of its own end (`RUN_NOTICES`); the title is the task's own words and stays as it is. */
  readonly run: Readonly<Record<Notice, (title: string) => string>>;
  /** The one line a task's end says when no notice does (`CLOSING_LINES`). */
  readonly closing: Readonly<Record<ClosingKind, (title: string) => string>>;
  readonly writtenUp: string;
  /** The line a task's reply that was too long to send whole ends with (`REPLY_TOO_LONG_TEXT`). */
  readonly tooLong: string;
  readonly noAnswer: string;
  readonly unfinished: (title: string) => string;
}

/** The kind of model trouble, as a person reads it in the brackets of a notice. */
const PROBLEM: Readonly<Record<Exclude<Voice, "en">, Readonly<Record<ModelProblemKind, string>>>> = {
  ko: {
    refused: "키가 맞지 않아요",
    no_money: "크레딧 부족",
    rate_limited: "요청 한도 초과",
    overloaded: "과부하",
    down: "연결 안 됨",
    bad_model: "쓸 수 없는 모델",
    signed_out: "로그아웃됨",
    not_eligible: "이 요금제로는 쓸 수 없어요",
    plan_limit: "요금제 한도 도달",
  },
  es: {
    refused: "clave incorrecta",
    no_money: "sin crédito",
    rate_limited: "límite de uso",
    overloaded: "sobrecargado",
    down: "sin conexión",
    bad_model: "modelo no disponible",
    signed_out: "sesión cerrada",
    not_eligible: "tu plan no lo incluye",
    plan_limit: "límite del plan alcanzado",
  },
};

const NOT_ELIGIBLE: Readonly<Record<Exclude<Voice, "en">, string>> = {
  ko: "ChatGPT 요금제에 이 기능이 포함돼 있지 않아요. Plus, Pro 또는 업무용 요금제가 필요해요.",
  es: "Tu plan de ChatGPT no incluye esto. Necesita Plus, Pro o un plan de trabajo.",
};

const korean = (): NoticeWords => {
  const p = PROBLEM.ko;
  const stop = (title: string) => `죄송해요, "${title}" 작업에서 막혀서 멈춰야 했어요. 다시 해 볼까요?`;
  const limit = (title: string) => `오늘 한도에 도달해서 "${title}" 작업을 멈춰야 했어요. 내일 다시 말씀해 주시면 이어서 할게요.`;
  const sparks = (title: string) => `이번 주 스파크를 다 써서 "${title}" 작업을 멈춰야 했어요. 스파크가 다시 채워지면 말씀해 주세요. 이어서 할게요.`;
  const down = (title: string, kind: ModelProblemKind, then: string) =>
    `"${title}" 작업을 멈춰야 했어요. 모델에 연결하는 데 문제가 있어요 (${p[kind]}). ${then}`;
  const own = (title: string, kind: ModelProblemKind, then: string) =>
    `"${title}" 작업을 멈춰야 했어요. 쓰시는 모델에 연결하는 데 문제가 있어요 (${p[kind]}). ${then}`;
  const turnDown = (kind: ModelProblemKind) => `모델에 연결하는 데 문제가 있어요 (${p[kind]}). 잠시 후에 다시 시도해 주세요.`;
  const turnOwn = (kind: ModelProblemKind, then: string) => `쓰시는 모델에 연결하는 데 문제가 있어요 (${p[kind]}). ${then}`;
  return {
    turn: {
      lost_thread: "죄송해요, 잠깐 말의 흐름을 놓쳤어요. 다시 보내 주실래요?",
      unanswered: "죄송해요, 지금은 답을 드리지 못했어요. 아무 말이나 보내 주시면 이어서 할게요.",
      partway: "죄송해요, 중간까지 하다가 멈췄어요. 일부는 이미 끝났을 수 있으니 아직 필요한 게 뭔지 알려 주세요.",
      out_of_room: "한 번에 하기엔 더 살펴볼 게 많아서 여기서 멈췄어요. 계속할까요?",
      day_limit: "오늘 한도에 도달해서 지금은 이 일을 맡을 수 없어요. 내일 다시 보내 주시면 이어서 할게요.",
      sparks_out:
        "이번 주 스파크를 다 써서 다시 채워질 때까지 쉬고 있어요. 그때 다시 보내 주시면 이어서 할게요. 언제인지는 설정의 요금제와 스파크에서 알 수 있어요.",
      day_limit_partway: "하던 중에 오늘 한도에 도달했어요. 그때까지 한 일은 처리됐고, 나머지는 내일까지 기다려야 해요.",
      sparks_out_partway:
        "하던 중에 이번 주 스파크를 다 썼어요. 그때까지 한 일은 처리됐고, 나머지는 스파크가 다시 채워질 때까지 기다려야 해요. 언제인지는 설정의 요금제와 스파크에서 알 수 있어요.",
      stuck: "넘어갈 수 없는 확인 단계에서 막혀서 여기서 멈췄어요. 다시 해 볼까요?",
      stalled: "막힌 채로 답을 받지 못해서 여기서 멈췄어요. 다시 해 볼까요?",
      not_started: "시작하지 못했어요. 다른 작업들이 자리를 너무 오래 차지하고 있었어요. 다시 해 볼까요?",
      no_answer: "멈췄어요. 당신의 답을 기다렸는데 받지 못했어요. 준비되면 다시 말씀해 주세요.",
      model_down: turnDown("down"),
      model_overloaded: turnDown("overloaded"),
      model_rate_limited: turnDown("rate_limited"),
      model_refused: turnOwn("refused", "설정에서 키를 확인하거나 사일로로 다시 바꿔 주세요."),
      model_no_money: turnOwn("no_money", "계정에 충전하거나 설정에서 사일로로 다시 바꿔 주세요."),
      model_bad_model: turnOwn("bad_model", "설정에서 다른 모델을 골라 주세요."),
      model_signed_out: turnOwn("signed_out", "ChatGPT에서 로그아웃돼서 설정에서 다시 로그인하거나 사일로로 다시 바꿔 주세요."),
      model_not_eligible: turnOwn("not_eligible", NOT_ELIGIBLE.ko),
      model_plan_limit: turnOwn(
        "plan_limit",
        "ChatGPT 요금제의 한도를 당분간 다 썼어요. chatgpt.com에서 사용량을 확인하거나 설정에서 사일로로 다시 바꿔 주세요.",
      ),
    },
    run: {
      lost_thread: stop,
      unanswered: stop,
      partway: stop,
      out_of_room: (title) => `"${title}" 작업은 한 번에 하기엔 더 살펴볼 게 많아서 여기서 멈췄어요. 계속할까요?`,
      day_limit: limit,
      sparks_out: sparks,
      day_limit_partway: limit,
      sparks_out_partway: sparks,
      stuck: (title) => `"${title}" 작업을 멈췄어요. 넘어갈 수 없는 확인 단계에서 막혔고 답도 받지 못했어요. 다시 해 볼까요?`,
      stalled: (title) => `"${title}" 작업을 멈췄어요. 더 이상 진행되지 않았고 답도 받지 못했어요. 다시 해 볼까요?`,
      no_answer: (title) =>
        `"${title}" 작업을 멈췄어요. 당신을 기다렸는데 (로그인, 직접 이어받기, 휴대폰이나 Mac에서 한 단계 마치기) 답을 받지 못했어요. 준비되면 다시 말씀해 주세요.`,
      not_started: (title) => `"${title}" 작업을 시작하지 못했어요. 다른 작업들이 자리를 너무 오래 차지하고 있었어요. 다시 해 볼까요?`,
      model_down: (title) => down(title, "down", "잠시 후에 다시 말씀해 주세요."),
      model_overloaded: (title) => down(title, "overloaded", "잠시 후에 다시 말씀해 주세요."),
      model_rate_limited: (title) => down(title, "rate_limited", "잠시 후에 다시 말씀해 주세요."),
      model_refused: (title) => own(title, "refused", "설정에서 키를 확인해 주세요."),
      model_no_money: (title) => own(title, "no_money", "계정에 충전하거나 설정에서 사일로로 다시 바꿔 주세요."),
      model_bad_model: (title) => own(title, "bad_model", "설정에서 다른 모델을 골라 주세요."),
      model_signed_out: (title) => own(title, "signed_out", "설정에서 ChatGPT에 다시 로그인해 주세요."),
      model_not_eligible: (title) => own(title, "not_eligible", NOT_ELIGIBLE.ko),
      model_plan_limit: (title) => own(title, "plan_limit", "ChatGPT 요금제의 한도가 다시 채워지면 말씀해 주세요."),
    },
    closing: {
      done: (title) => `"${title}" 작업을 마쳤어요.`,
      person: (title) => `말씀하신 대로 "${title}" 작업을 멈췄어요.`,
      signin_declined: (title) => `로그인을 허용하지 않으셔서 "${title}" 작업을 멈췄어요.`,
      payment_declined: (title) => `결제를 허용하지 않으셔서 "${title}" 작업을 멈췄어요.`,
      handover_lapsed: (title) => `"${title}" 작업을 멈췄어요. 직접 이어받기를 기다렸는데 시간이 지났어요.`,
      browser_gone: (title) => `Chrome에서 제 창이 계속 닫혀서 "${title}" 작업을 멈췄어요.`,
    },
    writtenUp: "정리해서 이 아래 카드에 담았어요. 더 파고들 수 있는 내용이 있으니 원하시면 말씀해 주세요.",
    tooLong: "너무 길어서 여기까지만 보냈어요. 나머지나 더 짧은 버전이 필요하면 말씀해 주세요. 다시 써 드릴게요.",
    noAnswer: "그건 답을 드리지 못했어요. 다른 말로 다시 말씀해 주시면 다시 해 볼게요.",
    unfinished: (title) => `"${title}" 작업이 끝까지 마무리되지 않았어요.`,
  };
};

const spanish = (): NoticeWords => {
  const p = PROBLEM.es;
  const stop = (title: string) => `Perdona, me atoré con "${title}" y tuve que parar. ¿Quieres que lo intente de nuevo?`;
  const limit = (title: string) => `Tuve que parar "${title}" porque llegué a mi límite de hoy. Pídemelo de nuevo mañana y lo retomo.`;
  const sparks = (title: string) => `Tuve que parar "${title}" porque usé todos los Sparks de esta semana. Pídemelo de nuevo cuando se recarguen y lo retomo.`;
  const down = (title: string, kind: ModelProblemKind, then: string) =>
    `Tuve que parar "${title}": tengo problemas para conectar con el modelo (${p[kind]}). ${then}`;
  const own = (title: string, kind: ModelProblemKind, then: string) =>
    `Tuve que parar "${title}": tengo problemas para conectar con tu modelo (${p[kind]}). ${then}`;
  const turnDown = (kind: ModelProblemKind) => `Tengo problemas para conectar con el modelo (${p[kind]}). Inténtalo de nuevo en un momento.`;
  const turnOwn = (kind: ModelProblemKind, then: string) => `Tengo problemas para conectar con tu modelo (${p[kind]}). ${then}`;
  return {
    turn: {
      lost_thread: "Perdona, perdí el hilo. ¿Puedes enviármelo de nuevo?",
      unanswered: "Perdona, no pude responder eso ahora. Envíame lo que quieras y lo retomo.",
      partway: "Perdona, avancé un poco con eso y me quedé a medias. Puede que parte ya esté hecha, así que dime qué te falta.",
      out_of_room: "Eso requiere más investigación de la que puedo hacer de una vez, así que paré ahí. ¿Quieres que siga?",
      day_limit: "Llegué a mi límite de hoy, así que no puedo encargarme de eso ahora. Envíamelo de nuevo mañana y lo retomo.",
      sparks_out:
        "Usé todos los Sparks de esta semana, así que descanso hasta que se recarguen. Envíamelo de nuevo entonces y lo retomo. Plan y Sparks, en Ajustes, dice cuándo.",
      day_limit_partway: "Llegué a mi límite de hoy a mitad de eso. Lo que ya había hecho quedó hecho; el resto tiene que esperar hasta mañana.",
      sparks_out_partway:
        "Usé todos los Sparks de esta semana a mitad de eso. Lo que ya había hecho quedó hecho; el resto espera hasta que se recarguen. Plan y Sparks, en Ajustes, dice cuándo.",
      stuck: "Me atoré en una verificación que no pude pasar, así que paré ahí. ¿Quieres que lo intente de nuevo?",
      stalled: "Me atoré y no recibí respuesta, así que paré ahí. ¿Quieres que lo intente de nuevo?",
      not_started: "No pude empezar eso: mis otras tareas ocuparon todos los lugares demasiado tiempo. ¿Quieres que lo intente de nuevo?",
      no_answer: "Paré: estaba esperando tu respuesta y no la recibí. Pídemelo de nuevo cuando estés listo.",
      model_down: turnDown("down"),
      model_overloaded: turnDown("overloaded"),
      model_rate_limited: turnDown("rate_limited"),
      model_refused: turnOwn("refused", "Revisa la clave en Ajustes o vuelve a Sylo."),
      model_no_money: turnOwn("no_money", "Recarga la cuenta o vuelve a Sylo en Ajustes."),
      model_bad_model: turnOwn("bad_model", "Elige otro modelo en Ajustes."),
      model_signed_out: turnOwn("signed_out", "ChatGPT cerró mi sesión, así que vuelve a iniciarla en Ajustes o vuelve a Sylo."),
      model_not_eligible: turnOwn("not_eligible", NOT_ELIGIBLE.es),
      model_plan_limit: turnOwn("plan_limit", "Se agotó por ahora el límite de tu plan de ChatGPT. Consulta tu uso en chatgpt.com o vuelve a Sylo en Ajustes."),
    },
    run: {
      lost_thread: stop,
      unanswered: stop,
      partway: stop,
      out_of_room: (title) => `"${title}" requería más investigación de la que podía hacer de una vez, así que paré ahí. ¿Quieres que siga?`,
      day_limit: limit,
      sparks_out: sparks,
      day_limit_partway: limit,
      sparks_out_partway: sparks,
      stuck: (title) => `Paré "${title}": se atoró en una verificación que no pude pasar y no recibí respuesta. ¿Quieres que lo intente de nuevo?`,
      stalled: (title) => `Paré "${title}": dejó de avanzar y no recibí respuesta. ¿Quieres que lo intente de nuevo?`,
      no_answer: (title) =>
        `Paré "${title}": estaba esperando algo de ti (iniciar sesión, tomar el control o terminar un paso en tu teléfono o Mac) y no recibí respuesta. Pídemelo de nuevo cuando estés listo.`,
      not_started: (title) => `No pude empezar "${title}": mis otras tareas ocuparon todos los lugares demasiado tiempo. ¿Quieres que lo intente de nuevo?`,
      model_down: (title) => down(title, "down", "Pídemelo de nuevo en un momento."),
      model_overloaded: (title) => down(title, "overloaded", "Pídemelo de nuevo en un momento."),
      model_rate_limited: (title) => down(title, "rate_limited", "Pídemelo de nuevo en un momento."),
      model_refused: (title) => own(title, "refused", "Revisa la clave en Ajustes."),
      model_no_money: (title) => own(title, "no_money", "Recarga la cuenta o vuelve a Sylo en Ajustes."),
      model_bad_model: (title) => own(title, "bad_model", "Elige otro modelo en Ajustes."),
      model_signed_out: (title) => own(title, "signed_out", "Vuelve a iniciar sesión en ChatGPT en Ajustes."),
      model_not_eligible: (title) => own(title, "not_eligible", NOT_ELIGIBLE.es),
      model_plan_limit: (title) => own(title, "plan_limit", "Pídemelo de nuevo cuando se restablezca el límite de tu plan de ChatGPT."),
    },
    closing: {
      done: (title) => `"${title}" está listo.`,
      person: (title) => `Paré "${title}", como pediste.`,
      signin_declined: (title) => `Dijiste que no al inicio de sesión, así que paré "${title}".`,
      payment_declined: (title) => `Dijiste que no al pago, así que paré "${title}".`,
      handover_lapsed: (title) => `Paré "${title}": esperó a que tomaras el control y se acabó el tiempo de espera.`,
      browser_gone: (title) => `Algo seguía cerrando mi ventana en tu Chrome, así que paré "${title}".`,
    },
    writtenUp: "Está escrito en la tarjeta de aquí abajo. Había más que podía investigar, si quieres.",
    tooLong: "Era demasiado largo para enviarlo entero, así que termina aquí. Pídeme el resto o una versión más corta y lo escribo de nuevo.",
    noAnswer: "No tengo una respuesta para eso. Dilo de otra manera y lo intento de nuevo.",
    unfinished: (title) => `"${title}" terminó sin completarse.`,
  };
};

/** The tables by language, built on each call so no module binding holds them; English is not here, it is the text in `turns.ts` and `runs.ts`. */
const WORDS: Readonly<Record<Exclude<Voice, "en">, () => NoticeWords>> = { ko: korean, es: spanish };

/** The words for a language tag, or undefined for English (and any language not held), where the caller keeps the text it always had. */
export function noticeWordsFor(tag: string | undefined): NoticeWords | undefined {
  const voice = voiceOf(tag);
  return voice === "en" ? undefined : WORDS[voice]();
}
