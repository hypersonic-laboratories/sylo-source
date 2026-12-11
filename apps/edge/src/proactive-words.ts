// The fixed lines your Sylo says on its own, with no turn behind them, in the languages the app is written in besides English (Korean and Spanish). English is the
// text each place always said; the others say the same. Fixed copy: a name, a time or a model is a variable, never inflected here (Korean is phrased so a name that
// ends in a vowel or a consonant both read right). The being is never an agent, assistant or bot in any language.
import type { ModelProblemKind } from "@sylo/protocol/client/model";

/** A line says which kind of end a coding session came to. */
export type SessionEnd = "ended" | "finished";

export interface ProactiveWords {
  /** The tag Intl formats a time in. */
  readonly locale: string;
  /** What a reminder's message and notice begin with. */
  readonly reminderPrefix: string;
  /** A reminder that fired late says when it was due. */
  readonly reminderLate: (due: string) => string;
  /** A coding session on the person's computer ended or finished its turn: the line, the folder's name and the computer's when it is named. */
  readonly session: (name: string, computer: string | undefined, end: SessionEnd) => string;
  /** Said once for each pause when background work pauses because no device was used (rule 118). */
  readonly routinesPaused: string;
  /** A Vault form could not be opened because the device cannot check it is them. */
  readonly vaultUnconfirmed: string;
  /** The typed password's Add a login was sent to a device, which is where the person types the password: said once, never "opened" before the device shows it. */
  readonly vaultSent: (device: "phone" | "computer" | "device") => string;
  /** No device of theirs could show Add a login at all. */
  readonly vaultUnavailable: string;
  /** The words in a connection's trouble line's brackets, by kind. */
  readonly problem: Readonly<Record<ModelProblemKind, string>>;
  readonly planCannotUse: (model: string) => string;
  /** `provider` is what the line calls a connection: a name, or "your local model" in `local`. */
  readonly fallback: (provider: string, why: string) => string;
  readonly swap: (from: string, to: string) => string;
  readonly recovered: (provider: string) => string;
  /** What a model on the person's own computer is called in these lines (`theirs`), and in the line of its recovery. */
  readonly localModel: { readonly their: string; readonly name: string };
  /** What a connection that has no name is called. */
  readonly yourModel: string;
}

// A function, not a constant: module scope is shared by every Durable Object in the isolate.
function english(): ProactiveWords {
  return {
    locale: "en-US",
    reminderPrefix: "Reminder: ",
    reminderLate: (due) => ` (due ${due})`,
    session: (name, computer, end) =>
      `The ${name} session${computer === undefined ? "" : ` on ${computer}`} ${end === "ended" ? "ended" : "finished its turn"}.`,
    routinesPaused:
      "I've paused your routines: none of your devices has been used for three days, so I can't run them on my own. They'll start again the next time you open the app.",
    vaultUnconfirmed: "None of your devices could check it's you, so I didn't open that.",
    vaultSent: (device) => `I've sent Add a login to your ${device}. Type the password there.`,
    vaultUnavailable: "I couldn't open Add a login on any of your devices. Open Sylo on your phone or computer and ask me again.",
    problem: {
      refused: "wrong key",
      no_money: "out of credits",
      rate_limited: "rate limited",
      overloaded: "overloaded",
      down: "unreachable",
      bad_model: "model not available",
      signed_out: "signed out",
      not_eligible: "plan doesn’t include this",
      plan_limit: "plan limit reached",
    },
    planCannotUse: (model) => `plan can’t use ${model}`,
    fallback: (provider, why) => `Having trouble reaching ${provider} (${why}). Falling back to Sylo for now.`,
    swap: (from, to) => `Your ChatGPT plan can’t use ${from}. Using ${to} instead.`,
    recovered: (provider) => `${provider} is answering again.`,
    localModel: { their: "your local model", name: "Your local model" },
    yourModel: "your model",
  };
}

// A function, not a constant: module scope is shared by every Durable Object in the isolate.
function korean(): ProactiveWords {
  return {
    locale: "ko-KR",
    reminderPrefix: "미리 알림: ",
    reminderLate: (due) => ` (예정 시각: ${due})`,
    session: (name, computer, end) =>
      `${computer === undefined ? "" : `${computer}의 `}${name} 세션이 ${end === "ended" ? "종료됐어요" : "이번 작업을 마쳤어요"}.`,
    routinesPaused: "루틴을 잠시 멈췄어요. 사흘 동안 어떤 기기도 사용하지 않아서 제가 혼자 실행할 수 없어요. 다음에 앱을 열면 다시 시작할게요.",
    vaultUnconfirmed: "어떤 기기에서도 본인 확인이 되지 않아서 열지 않았어요.",
    vaultSent: (device) => `로그인 정보 추가를 ${{ phone: "휴대폰", computer: "컴퓨터", device: "기기" }[device]}로 보냈어요. 비밀번호는 거기서 입력해 주세요.`,
    vaultUnavailable: "어떤 기기에서도 로그인 정보 추가를 열지 못했어요. 휴대폰이나 컴퓨터에서 Sylo를 연 뒤 다시 말씀해 주세요.",
    problem: {
      refused: "키가 맞지 않음",
      no_money: "크레딧 소진",
      rate_limited: "요청 한도 초과",
      overloaded: "과부하",
      down: "연결할 수 없음",
      bad_model: "사용할 수 없는 모델",
      signed_out: "로그인 필요",
      not_eligible: "요금제에 포함되지 않음",
      plan_limit: "요금제 한도 도달",
    },
    planCannotUse: (model) => `요금제에서 쓸 수 없는 모델: ${model}`,
    fallback: (provider, why) => `${provider}에 연결하는 데 문제가 있어요 (${why}). 우선 사일로로 대신 답할게요.`,
    swap: (from, to) => `ChatGPT 요금제에서 쓸 수 없는 모델이에요 (${from}). 대신 ${to} 모델로 바꿀게요.`,
    recovered: (provider) => `${provider} 연결이 다시 돌아왔어요.`,
    localModel: { their: "내 로컬 모델", name: "내 로컬 모델" },
    yourModel: "내 모델",
  };
}

// A function, not a constant: module scope is shared by every Durable Object in the isolate.
function spanish(): ProactiveWords {
  return {
    locale: "es-419",
    reminderPrefix: "Recordatorio: ",
    reminderLate: (due) => ` (programado: ${due})`,
    session: (name, computer, end) =>
      `La sesión ${name}${computer === undefined ? "" : ` en ${computer}`} ${end === "ended" ? "terminó" : "terminó su turno"}.`,
    routinesPaused:
      "Pausé tus rutinas: ninguno de tus dispositivos se ha usado en tres días, así que no puedo ejecutarlas por mi cuenta. Se reanudarán la próxima vez que abras la app.",
    vaultUnconfirmed: "Ninguno de tus dispositivos pudo comprobar que eres tú, así que no lo abrí.",
    vaultSent: (device) =>
      `Envié Agregar un inicio de sesión a tu ${{ phone: "teléfono", computer: "computadora", device: "dispositivo" }[device]}. Escribe la contraseña allí.`,
    vaultUnavailable: "No pude abrir Agregar un inicio de sesión en ninguno de tus dispositivos. Abre Sylo en tu teléfono o computadora y vuelve a pedírmelo.",
    problem: {
      refused: "clave incorrecta",
      no_money: "sin créditos",
      rate_limited: "límite de solicitudes",
      overloaded: "sobrecargado",
      down: "sin conexión",
      bad_model: "modelo no disponible",
      signed_out: "sesión cerrada",
      not_eligible: "tu plan no lo incluye",
      plan_limit: "límite del plan alcanzado",
    },
    planCannotUse: (model) => `tu plan no puede usar ${model}`,
    fallback: (provider, why) => `Tengo problemas para conectar con ${provider} (${why}). Por ahora respondo con Sylo.`,
    swap: (from, to) => `Tu plan de ChatGPT no puede usar ${from}. Uso ${to} en su lugar.`,
    recovered: (provider) => `${provider} vuelve a responder.`,
    localModel: { their: "tu modelo local", name: "Tu modelo local" },
    yourModel: "tu modelo",
  };
}

/** The words for a person's language (`ko`, `es`); English for none, and for any language the app has no words for, which are said as ever. */
export function proactiveWords(language: string | undefined): ProactiveWords {
  switch (language) {
    case "ko":
      return korean();
    case "es":
      return spanish();
    default:
      return english();
  }
}
