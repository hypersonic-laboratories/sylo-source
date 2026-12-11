// The few fixed English words recall reads besides a note's own: who someone is to the person ("my wife", "my daughter"), what kind of thing a message
// is about (food and drink, flying), and whether a note says how they want that kind of thing (a "never", a "hate", an "allergic"). A message rarely
// shares its words with the fact it needs: "write a text to my wife" with "Hana is Alex's wife", "what departure should I aim for" with "Alex hates early
// flights", "dinner ideas" with "Alex is lactose intolerant". Recall by meaning catches some of them; these catch the rest without a model, and only
// for the person's own facts that recall may show anyway (`eligibleNotes`). Words are matched folded (`foldForSearch`) and whole, or with a plural's
// "s" off. Another language falls back on recall by words and meaning, as before.
import { foldForSearch, wordsOf } from "@sylo/cli/note-search";

/** Who someone is to the person, as a message says it ("my wife", "our son") and a note or Personal Info's relation does. Pets count: "the dog sitter". */
export const RELATION_WORDS: ReadonlySet<string> = new Set(
  (
    "wife husband spouse partner girlfriend boyfriend fiance fiancee son sons daughter child children kid kids baby toddler mum mom mother dad father parent " +
    "brother sister sibling grandma granny grandmother grandpa grandfather grandson granddaughter aunt uncle cousin niece nephew stepson stepdaughter " +
    "stepmum stepmom stepdad boss manager flatmate roommate dog dogs puppy cat cats kitten"
  ).split(" "),
);

/**
 * The kinds of thing a message can be about where a fact of how they want it decides the answer: what they eat and drink, and flying. A word of a kind in a
 * message and in a note puts them in the same kind.
 */
export const KIND_WORDS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [
    "food",
    new Set(
      (
        "food eat eats eating ate dinner lunch breakfast brunch supper meal recipe cook cooking bake baking snack dish restaurant menu takeaway takeout " +
        "dessert grocery groceries coffee latte cappuccino tea drink smoothie milkshake cocktail wine beer cafe bakery pizza sushi burger sandwich salad " +
        "soup pasta noodle rice curry dumpling shrimp prawn seafood fish shellfish chicken beef pork meat cheese milk dairy lactose gluten vegan " +
        "vegetarian nut nuts peanut egg eggs spicy diet allergic allergy allergies intolerant intolerance kosher halal"
      ).split(" "),
    ),
  ],
  ["flying", new Set("fly flies flying flight airport airline plane departure depart departing arrival layover stopover redeye boarding aisle".split(" "))],
]);

/** Words that make a fact one of how they want a thing: a dislike, a rule of theirs, a need, a taste. Folded, so "can't" is "cant". */
const WANT_WORDS: ReadonlySet<string> = new Set(
  (
    "hate hated dislike avoid never no not nothing cant cannot dont doesnt wont only prefer preferred rather allergic allergy allergies intolerant " +
    "intolerance vegan vegetarian kosher halal love like favourite favorite"
  ).split(" "),
);

/** A word with a plural's or a verb's "s" off when four letters are left, as the lists above are written (a shorter word's plural is in them as it is). */
function single(word: string): string {
  return word.length >= 5 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
}

/** The words of a text as these lists read them: folded, each whole and with its "s" off. */
export function cueWords(text: string): ReadonlySet<string> {
  const words = wordsOf(foldForSearch(text));
  return new Set([...words, ...words.map(single)]);
}

/** The relation words `words` hold. */
export function relationsIn(words: ReadonlySet<string>): ReadonlySet<string> {
  return new Set([...words].filter((word) => RELATION_WORDS.has(word)));
}

/** The kinds of thing `words` are about. */
export function kindsIn(words: ReadonlySet<string>): ReadonlySet<string> {
  return new Set([...KIND_WORDS].flatMap(([kind, list]) => ([...words].some((word) => list.has(word)) ? [kind] : [])));
}

/** Whether `words` say how they want something: one of the words of a dislike, a rule, a need or a taste. */
export function saysWhatTheyWant(words: ReadonlySet<string>): boolean {
  return [...words].some((word) => WANT_WORDS.has(word));
}
