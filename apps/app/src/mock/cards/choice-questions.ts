/**
 * The choice questions the dev states ask (mock/cards/requests.ts builds a scenario from each), as plain data with no app imports, so a layout test can draw every one
 * of them (features/chat/cards/requests/choice-geometry.render.test.ts) without loading the app.
 */
import type { ChoiceRequest } from "./types";

type Options = ChoiceRequest["options"];

/** Dinner, the everyday question (dev state `dinner`). */
export const MOOD: ChoiceRequest = {
  id: "dinner-pick",
  kind: "choice",
  question: "What are you in the mood for?",
  options: [
    { id: "thai", label: "Thai", detail: "About 35 min" },
    { id: "pizza", label: "Pizza", detail: "About 25 min" },
    { id: "sushi", label: "Sushi", detail: "About 40 min" },
    { id: "surprise", label: "Surprise me" },
  ],
};

/** Dinner with long words on its chips (dev state `dinner-long`; `multi` adds a detail to the second). */
export function dinnerLongOptions(multi = false): Options {
  return [
    { id: "warm", label: "Something warm and cosy: pasta with garlic, chilli and whatever greens are in the fridge" },
    { id: "fresh", label: "Quick and fresh: eggs on toast with tomatoes and a handful of rocket", ...(multi ? { detail: "About 10 min, one pan" } : {}) },
  ];
}

/** The several-to-pick dinner question (dev state `dinner-avoid`). */
export const DINNER_AVOID_OPTIONS: Options = [
  { id: "shellfish", label: "Shellfish", detail: "Sam doesn’t eat it" },
  { id: "peanuts", label: "Peanuts" },
  { id: "dairy", label: "Dairy" },
  { id: "spicy", label: "Very spicy" },
];

export const VERY_LONG =
  "Something warm and cosy and slow: a big pot of pasta with garlic, chilli, anchovies, whatever greens are in the fridge, a little lemon, plenty of olive oil, a handful of toasted breadcrumbs and a grating of hard cheese, eaten on the sofa with the lights low";

/**
 * The labels a chip has to hold (dev states): what a model sends is not always a word or two. Each case is a question's options at an extreme of what
 * one chip's words can be, so the layout is seen at all of them: a word, a very long sentence, nine chips, words with no space to break at, and a label with a
 * detail under it.
 */
export const CHOICE_CASES: Record<string, { id: string; label: string; detail?: string }[]> = {
  short: [
    { id: "a", label: "Thai" },
    { id: "b", label: "Pizza" },
    { id: "c", label: "Soup" },
  ],
  "very-long": [
    { id: "a", label: VERY_LONG },
    { id: "b", label: "Quick one" },
  ],
  nine: [
    "Thai green curry with rice",
    "Margherita pizza",
    "Soup",
    "A big salad with whatever is in the fridge and a boiled egg on top",
    "Ramen",
    "Tacos",
    "Omelette",
    "Dumplings from the freezer, steamed, with chilli oil and a little black vinegar",
    "Skip dinner",
  ].map((label, i) => ({ id: `o${i}`, label })),
  unbreakable: [
    { id: "a", label: "Supercalifragilisticexpialidocious-and-antidisestablishmentarianism-pasta-with-extra-garlic-and-cheese" },
    { id: "b", label: "https://example.com/a/very/long/path/that/never/breaks/for/a/space/anywhere" },
  ],
  detail: [
    {
      id: "a",
      label: "Something warm and cosy: pasta with garlic, chilli and whatever greens are in the fridge",
      detail: "About 25 minutes, one pot, and a lot of washing up afterwards if you are not careful with the chilli",
    },
    { id: "b", label: "Quick", detail: "10 min" },
  ],
};

/** Every choice question the dev states ask, by the name of the scenario that asks it. */
export const CHOICE_QUESTIONS: { name: string; multi: boolean; options: Options }[] = [
  { name: "dinner", multi: false, options: MOOD.options },
  { name: "dinner-avoid", multi: true, options: DINNER_AVOID_OPTIONS },
  { name: "dinner-long", multi: false, options: dinnerLongOptions() },
  { name: "dinner-long-multi", multi: true, options: dinnerLongOptions(true) },
  ...Object.entries(CHOICE_CASES).map(([name, options]) => ({ name: `choice-${name}`, multi: false, options })),
  ...["very-long", "nine", "detail"].map((name) => ({ name: `choice-${name}-multi`, multi: true, options: CHOICE_CASES[name] ?? [] })),
];
