// biome-ignore-all lint/security/noSecrets: translated copy, which only looks random.
// The guided start's fixed messages in the languages the app is written in besides English (Korean and Spanish): the same words as `beatText` says in English, for a
// person whose app is set to one of them. Fixed copy: nothing the person brought in reaches it, and the names are variables, never inflected here (Korean
// sentences are phrased so a name ending in a vowel or a consonant both read right). The being is never an agent, assistant or bot in any language.
import type { SourceStatus } from "./sources.ts";

/** The words of one language: each beat's, and how an import's end is said. */
export interface OnboardingWords {
  /** What your Sylo is called here when the person has not named it. */
  readonly unnamed: string;
  /** The first beat: a greeting that names the person when it knows them, then who your Sylo is. */
  readonly hello: (name: string, person: string | undefined) => string;
  readonly beat2: string;
  /** Beat 3's words, before its email card. */
  readonly beat3: string;
  readonly beat4: string;
  readonly beat5: string;
  /** Beat 6's words, before its import card. */
  readonly beat6: string;
  /** Beat 7's words; the plate question follows them unless the place step does. */
  readonly beat7: string;
  readonly beat8: string;
  /** Beat 10's words, before its place card. */
  readonly beat10: string;
  /** Beat 11's words (the place was set), before the plate question. */
  readonly beat11: string;
  /** Beat 12's words (the place was skipped), before the plate question. */
  readonly beat12: string;
  /** The label of beat 8's button, which opens the import in Tasks. */
  readonly openInTasks: string;
  /** How an import ended, by phase: the phases that carry their own line (`nothing_new`, `in_forgotten`) are not here. */
  readonly end: Readonly<Partial<Record<SourceStatus["phase"], string>>>;
  /** Beat 9 for an import stopped before it finished its first part. Not in `end`: a stopped import says no end message of its own, only the guided start's beat does. */
  readonly stoppedUnread: string;
  /** The names the import's notes were filed under, `more` being how many more there are, or none. */
  readonly filed: (names: readonly string[], more: number) => string;
  /** The question every beat that ends the opening ends on. */
  readonly plate: string;
}

const KO: OnboardingWords = {
  unnamed: "사일로",
  hello: (name, person) => `${person === undefined ? "만나서 반가워요." : `만나서 반가워요, ${person}님.`} 저는 ${name}, 모든 일을 챙겨 드리려고 여기 있어요.`,
  beat2: "시작하는 가장 쉬운 방법은 이메일을 연결하는 거예요. 청구서 마감이나 항공편 변경처럼 중요한 메일만 알려 드리고, 나머지는 조용히 둘게요.",
  beat3: "부탁하지 않는 한 제가 먼저 무언가를 보내는 일은 절대 없으니 걱정하지 마세요.",
  beat4:
    "연결됐어요, 고마워요! 답장이나 청구서, 여행처럼 확인이 필요한 일이 아니면 받은편지함은 조용히 둘게요. 무엇을 알려 드릴지는 내 사일로의 루틴에서 바꿀 수 있어요.",
  beat5: "괜찮아요, 언제든 연결할 수 있어요. 말씀만 해 주세요.",
  beat6: "제가 몇 가지만 알고 있어도 훨씬 도움이 돼요. 이미 다른 AI 앱을 쓰고 있다면, 그 앱들이 기억하는 내용을 가져올 수 있어요.",
  beat7: "괜찮아요, 나중에 미피디아에서 해도 돼요.",
  beat8: "좋아요, 지금 미피디아에 추가하고 있어요. 할 일에서 진행 상황을 볼 수 있어요.",
  beat10:
    "하나만 더요. 어느 지역에 계세요? 아침 플랜의 날씨, 근처 장소, 시간대처럼 가까운 답을 드리는 데 써요. 무언가 필요할 때 알려 드릴 수 있도록 알림도 켤 수 있어요. 둘 다 선택이고, 나중에 설정에서 바꿀 수 있어요.",
  beat11:
    "고마워요! 매일 아침 7시 30분에 하루 플랜을 보내 드리고, 하루 중에 확인이 필요한 일이 생기면 짧게 알려 드릴게요. 둘 다 내 사일로의 루틴에서 바꿀 수 있어요.",
  beat12: "괜찮아요, 언제든 말씀해 주세요.",
  openInTasks: "할 일에서 열기",
  end: {
    failed: "방금은 읽을 수 없었어요. 미피디아에서 다시 시도해 볼 수 있어요.",
    brought: "다 됐어요! 기억들이 미피디아에 들어갔어요.",
    already_there: "그 안의 내용은 이미 미피디아에 있어서 새로 추가할 게 없었어요.",
    none_kept: "그 안의 내용은 이미 미피디아에 있어서 새로 추가할 게 없었어요.",
    not_about_you: "그 안에서 나에 대한 내용을 찾지 못해서 미피디아에 추가된 건 없어요.",
  },
  stoppedUnread: "다 읽기 전에 멈춰서 추가된 건 없어요. 미피디아에서 다시 시도해 볼 수 있어요.",
  filed: (names, more) => ` ${names.join(", ")}${more > 0 ? ` 외 ${more}개` : ""} 주제로 정리해 뒀어요.`,
  plate: "가장 먼저 처리할 일이 뭐예요?",
};

const ES: OnboardingWords = {
  unnamed: "Sylo",
  hello: (name, person) => `${person === undefined ? "Mucho gusto." : `Mucho gusto, ${person}.`} Soy ${name} y estoy aquí para ocuparme de todo.`,
  beat2:
    "La forma más fácil de empezar es conectar tu correo. Te aviso de los correos importantes, como una factura por vencer o un vuelo que cambió, y dejo el resto en silencio.",
  beat3: "No te preocupes, nunca envío nada a menos que me lo pidas.",
  beat4:
    "¡Conectado, gracias! Tu bandeja de entrada seguirá en silencio salvo que algo te necesite, como una respuesta, una factura o un viaje. Puedes cambiar de qué te aviso en Tu Sylo, en Rutinas.",
  beat5: "Sin problema, puedes conectarlo cuando quieras. Solo pídemelo.",
  beat6: "También ayuda que sepa un poco sobre ti. Si ya usas otras apps de IA, puedes traer lo que recuerdan de ti.",
  beat7: "No te preocupes, puedes hacerlo más tarde desde Mepedia.",
  beat8: "Perfecto, ya lo estoy agregando a tu Mepedia. Puedes seguir el avance en Tareas.",
  beat10:
    "Una cosa más: ¿en qué ciudad estás? Lo uso para respuestas locales, como el clima en tu plan de la mañana, lugares cercanos y tu zona horaria. También puedes activar las notificaciones, para avisarte cuando algo te necesite. Ambas son opcionales y puedes cambiarlas luego en Ajustes.",
  beat11:
    "¡Gracias! Cada mañana a las 7:30 te enviaré un plan para tu día y, durante el día, un aviso breve cuando algo te necesite. Puedes cambiar ambos en Tu Sylo, en Rutinas.",
  beat12: "Sin problema, puedes decírmelo cuando quieras.",
  openInTasks: "Abrir en Tareas",
  end: {
    failed: "Ahora no pude leerlo. Puedes intentarlo de nuevo desde Mepedia.",
    brought: "¡Listo! Tus recuerdos ya están en tu Mepedia.",
    already_there: "Todo lo que había ahí ya estaba en tu Mepedia, así que no había nada nuevo que agregar.",
    none_kept: "Todo lo que había ahí ya estaba en tu Mepedia, así que no había nada nuevo que agregar.",
    not_about_you: "No encontré nada sobre ti ahí, así que no se agregó nada a tu Mepedia.",
  },
  stoppedUnread: "Me detuve antes de terminar eso, así que no se agregó nada. Puedes intentarlo de nuevo desde Mepedia.",
  filed: (names, more) => ` Los archivé en ${names.join(", ")}${more > 0 ? ` y ${more} más` : ""}.`,
  plate: "¿Qué es lo primero en tu lista?",
};

const LANGUAGES: ReadonlyMap<string, OnboardingWords> = new Map([
  ["ko", KO],
  ["es", ES],
]);

/** The words for a person's language (`ko`, `es`), or none for English and any language the app has no words for: those are said in English as ever. */
export function onboardingWords(language: string | undefined): OnboardingWords | undefined {
  return language === undefined ? undefined : LANGUAGES.get(language);
}
