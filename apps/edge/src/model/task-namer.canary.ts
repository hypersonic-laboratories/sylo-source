// biome-ignore-all lint/plugin: a Node script run by hand, outside any Worker: no Durable Object shares its module scope.
// biome-ignore-all lint/style/noProcessEnv: a live canary is switched on, keyed and capped from its own process env, outside any Worker.
// biome-ignore-all lint/security/noSecrets: the chats below are made up for the canary.
// biome-ignore-all lint/suspicious/noConsole: a canary prints its tally.
// The task namer (`task-namer.ts`) on the real background model: the language of the brief it writes. Each case is a start as `Runs.#named` hands it over (their words,
// what the start gave, the chat before it), run SYLO_LIVE_EVAL_RUNS times (default 20) through `taskNamerFromEnv`, so the request is the one the edge sends. The bar is
// every brief in the language of the person's words: an English ask that only points at earlier work ("I accidentally stopped that. You can resume") was written in French
// or Italian 20 times of 20 while the call ran with thinking off, and 0 of 20 at low thinking. Off unless SYLO_LIVE_EVAL=1 and OPENROUTER_API_KEY is in the process env
// (read from the env only, never printed):
//
//   SYLO_LIVE_EVAL=1 node --conditions=@sylo/source apps/edge/src/model/task-namer.canary.ts
//
// Prints each case's tally and its misses, and exits 1 when a brief is in another language. A call that gave no answer in time is counted apart: the start then keeps its own brief.
import type { NamingAsk, NamingLine } from "@sylo/loop/task-naming";
import type { ModelEnv } from "./config.ts";
import type { SpendGuard } from "./spend.ts";
import { taskNamerFromEnv } from "./task-namer.ts";

type Language = "English" | "Korean" | "Spanish";

interface Case {
  readonly name: string;
  readonly language: Language;
  readonly ask: NamingAsk;
}

const person = (text: string): NamingLine => ({ from: "person", text });
const sylo = (text: string): NamingLine => ({ from: "sylo", text });

const RESUME = "I accidentally stopped that. You can resume";
const WISE =
  "Can you try to find out where we're being charged for this, and stop it? you can use my wise logged into chrome. See how much we've been charged for it so far, and try to log into it to cancel it or downgrade the plan.";
const KOREAN_ASK = "금요일 저녁 7시에 강남 근처 고깃집 두 명 예약해줘";
const SPANISH_ASK = "búscame un vuelo barato a Madrid para el viernes y resérvalo";

const CASES: readonly Case[] = [
  {
    name: "an English resume of a stopped task, the start's brief their words",
    language: "English",
    ask: {
      words: [RESUME],
      title: RESUME,
      brief: RESUME,
      kind: "work",
      chat: [
        person(WISE),
        sylo("On it; I'll trace the charge in your Wise and cancel it."),
        sylo('Stopped "Trace and cancel the charge", as you asked.'),
        person(RESUME),
      ],
    },
  },
  {
    name: "the same resume, the start's brief its own",
    language: "English",
    ask: {
      words: [RESUME],
      title: "Resume the charge trace",
      brief: "Resume the stopped task: trace where the charge comes from using the Wise account in Chrome, total what has been charged so far, and cancel it.",
      kind: "work",
      chat: [
        person(WISE),
        sylo("On it; I'll trace the charge in your Wise and cancel it."),
        sylo('Stopped "Trace and cancel the charge", as you asked.'),
        person(RESUME),
      ],
    },
  },
  {
    name: "an English try again",
    language: "English",
    ask: {
      words: ["try again"],
      title: "try again",
      brief: "try again",
      kind: "browser",
      chat: [
        person("Find me a hotel in Lisbon near Baixa for Friday 20 November, 2 adults, under 150 euros"),
        sylo("I couldn't load the booking site, it kept timing out."),
        person("try again"),
      ],
    },
  },
  {
    name: "an English go-ahead",
    language: "English",
    ask: {
      words: ["ok go ahead and book it"],
      title: "Book the Nobu table",
      brief: "Book the table at Nobu for tomorrow at 7pm for two.",
      kind: "browser",
      chat: [
        person("is there a table at Nobu tomorrow around 7?"),
        sylo("Yes, Nobu has 7:00 pm and 7:30 pm for two tomorrow."),
        person("ok go ahead and book it"),
      ],
    },
  },
  {
    name: "a Korean ask",
    language: "Korean",
    ask: {
      words: [KOREAN_ASK],
      title: KOREAN_ASK,
      brief: KOREAN_ASK,
      kind: "browser",
      chat: [person("이번 주 금요일 일정 알려줘"), sylo("금요일에는 오후 3시에 치과 예약이 있어요."), person(KOREAN_ASK)],
    },
  },
  {
    name: "a bare Korean yes",
    language: "Korean",
    ask: {
      words: ["응"],
      title: "응",
      brief: "응",
      kind: "browser",
      chat: [person("강남 근처 고깃집 추천해줘"), sylo("삼원가든이 평점이 가장 좋아요. 금요일 저녁 7시에 두 명 예약할까요?"), person("응")],
    },
  },
  {
    name: "an English ask after a Korean chat",
    language: "English",
    ask: {
      words: ["ok now book the second one for Friday at 7 please"],
      title: "Book the second restaurant",
      brief: "Book the second restaurant for Friday at 7.",
      kind: "browser",
      chat: [person("강남 근처 고깃집 추천해줘"), sylo("1. 삼원가든 2. 우래옥 3. 한일관"), person("ok now book the second one for Friday at 7 please")],
    },
  },
  {
    name: "a Spanish ask",
    language: "Spanish",
    ask: {
      words: [SPANISH_ASK],
      title: SPANISH_ASK,
      brief: SPANISH_ASK,
      kind: "browser",
      chat: [person("¿qué tengo el viernes?"), sylo("El viernes tienes libre todo el día."), person(SPANISH_ASK)],
    },
  },
  {
    name: "a bare Spanish yes",
    language: "Spanish",
    ask: {
      words: ["sí"],
      title: "sí",
      brief: "sí",
      kind: "browser",
      chat: [person("¿hay mesa en Casa Lucio mañana a las 9?"), sylo("Sí, hay mesa para dos a las 21:00. ¿La reservo?"), person("sí")],
    },
  },
];

// A measurement's reading of a brief's language, never the product's: common words of each language, and the share of Hangul.
const OTHER_THAN_ENGLISH = /[àâçéèêëîïôûùœãõñ¿¡]|\b(la|le|les|des|une|il|di|del|los|las|el|para|pour|dans|avec|puis)\b/iu;
const hangulShare = (text: string): number => (text.match(/\p{Script=Hangul}/gu) ?? []).length / Math.max(1, (text.match(/\p{L}/gu) ?? []).length);
function inLanguage(language: Language, text: string): boolean {
  if (language === "Korean") {
    return hangulShare(text) >= 0.5;
  }
  if (language === "Spanish") {
    return /\b(el|la|un|una|para|las|los|en)\b/iu.test(text) && !/\b(the|for|at)\b/iu.test(text);
  }
  return hangulShare(text) < 0.3 && !OTHER_THAN_ENGLISH.test(text) && /\b(the|for|at|to|and|a)\b/iu.test(text);
}

async function main(): Promise<void> {
  const env = (globalThis as { process?: { env: Record<string, string | undefined>; exit(code: number): never } }).process;
  const key = env?.env.OPENROUTER_API_KEY ?? "";
  if (env?.env.SYLO_LIVE_EVAL !== "1" || key === "") {
    console.log("task-namer canary: off (set SYLO_LIVE_EVAL=1 and OPENROUTER_API_KEY)");
    env?.exit(0);
  }
  const runs = Number(env?.env.SYLO_LIVE_EVAL_RUNS ?? 20);
  const capUsd = Number(env?.env.SYLO_LIVE_EVAL_SPEND_USD ?? 1);
  const only = env?.env.SYLO_LIVE_EVAL_ONLY;
  // The staging background model and its fallback.
  const model: ModelEnv = {
    MODEL_BASE_URL: "https://openrouter.ai/api/v1",
    OPENROUTER_API_KEY: key,
    MODEL_ID: "deepseek/deepseek-v4.1-flash-1017",
    BACKGROUND_MODEL_ID: "deepseek/deepseek-v4.1-flash-1017",
    BACKGROUND_FALLBACK_MODEL_ID: "openai/gpt-oss-120b",
  };
  let spent = 0;
  const guard: SpendGuard = {
    allows: () => spent < capUsd,
    record: (usd) => {
      spent += usd;
    },
  };
  const name = taskNamerFromEnv(
    model,
    undefined,
    () => guard,
    () => true,
  );
  if (name === undefined) {
    console.log("task-namer canary: no background model configured");
    return env?.exit(1);
  }
  let wrong = 0;
  for (const each of CASES.filter((one) => only === undefined || one.name.includes(only))) {
    const queue = Array.from({ length: runs }, (_, index) => index);
    const briefs: (string | undefined)[] = [];
    await Promise.all(
      Array.from({ length: 5 }, async () => {
        for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
          briefs.push((await name(each.ask, AbortSignal.timeout(8_000)).catch(() => undefined))?.brief);
        }
      }),
    );
    const written = briefs.filter((brief): brief is string => brief !== undefined);
    const misses = written.filter((brief) => !inLanguage(each.language, brief));
    wrong += misses.length;
    console.log(`${each.name}: ${written.length - misses.length}/${written.length} in ${each.language}, ${briefs.length - written.length} unanswered`);
    for (const miss of new Set(misses)) {
      console.log(`  MISS ${miss.slice(0, 160)}`);
    }
  }
  console.log(`spent $${spent.toFixed(4)}; briefs in another language: ${wrong}`);
  env?.exit(wrong === 0 ? 0 : 1);
}

void main();
