import { describe, expect, test } from "vitest";
import { canonicalFact, indexKey, isListKind, mergeFactItems } from "./fact-keys.ts";

describe("a key that names its value", () => {
  test.for([
    ["severe_allergy_shellfish", "true", "allergy", "shellfish (severe)", true],
    ["allergy_shellfish", "severe", "allergy", "shellfish (severe)", true],
    ["severe_allergy", "shellfish", "allergy", "shellfish (severe)", false],
    ["has_allergy", "shellfish", "allergy", "shellfish", false],
    ["shellfish_allergy", "yes", "allergy", "shellfish", true],
    ["allergic_to_peanuts", "anaphylactic", "allergy", "peanuts (anaphylactic)", true],
    ["allergy_strawberries", "mild", "allergy", "strawberries (mild)", true],
    ["severe_allergy_shellfish", "severely allergic to shellfish", "allergy", "severely allergic to shellfish", true],
    ["food_allergies", "shellfish, peanuts", "allergy", "shellfish, peanuts", false],
    ["allergy_shellfish", "false", "allergy", "not shellfish", true],
    ["shellfish", "severe allergy", "allergy", "shellfish (severe allergy)", true],
    ["is_vegetarian", "true", "diet", "vegetarian", true],
    ["dietary_preference", "pescatarian", "diet", "pescatarian", false],
    ["diet_type", "vegan", "diet", "vegan", false],
    ["gluten_free", "yes", "diet", "gluten-free", true],
    ["lactose_intolerant", "yes", "intolerance", "lactose", true],
    ["has_type_1_diabetes", "true", "condition", "type-1 diabetes", true],
    ["religion_muslim", "yes", "religion", "muslim", true],
    ["birthday_3_october", "true", "birthday", "3 October", true],
    ["date_of_birth", "1990-10-03", "birthday", "1990-10-03", false],
    ["lives_in_london", "true", "based_in", "London", true],
    ["lives_in", "London", "based_in", "London", false],
    ["medications", "sertraline", "medication", "sertraline", false],
  ] as const)("%s: <%s> is rewritten to %s: <%s>", ([predicate, value, wantPredicate, wantValue, embedded]) => {
    expect(canonicalFact(predicate, value)).toEqual({ predicate: wantPredicate, value: wantValue, changed: true, embedded });
  });
});

describe("a key that is a kind, or outside the vocabulary", () => {
  test.for([
    ["allergy", "shellfish (severe)"],
    ["diet", "pescatarian"],
    ["based_in", "Lisbon"],
    ["role", "Founder"],
    ["latest_notion_page", "Weekly Sync"],
    // A word that says whose or when is not a value: folding it into the kind would state something the key did not say.
    ["former_based_in", "Seoul (2019 to 2024)"],
    ["partner_allergy", "peanuts"],
    ["childhood_diet", "vegetarian"],
    // A word the vocabulary can't place, beside a value that says more than yes, may be a qualifier nobody listed.
    ["lives_in_spirit", "London"],
    ["favourite_fish", "salmon"],
  ])("%s: <%s> is left alone", ([predicate = "", value = ""]) => {
    expect(canonicalFact(predicate, value)).toEqual({ predicate, value, changed: false, embedded: false });
  });
});

describe("the index key", () => {
  test.for([
    ["severe_allergy_shellfish", "allergy"],
    ["allergy_shellfish", "allergy"],
    ["partner_allergy", "allergy"],
    ["is_vegetarian", "diet"],
    ["dietary_preference", "diet"],
    ["birthday_3_october", "birthday"],
    ["lives_in_london", "based_in"],
    ["former_based_in", "based_in"],
    ["role", "role"],
    ["works_on", "works_on"],
  ])("%s shows as %s", ([predicate = "", shown]) => {
    expect(indexKey(predicate)).toBe(shown);
  });

  test.for(["shellfish", "wedding_june_2019", "favourite_fish", "born_1990", "not a predicate"])("%s is not shown at all", (predicate) => {
    expect(indexKey(predicate)).toBeUndefined();
  });

  // Each of these keys IS its value, and the vocabulary of sensitive words can't know them all: shown in a keys-only index, each told a turn
  // about somebody else what this page says. The index shows a key only when every word of it names a kind.
  test.for([
    "is_gay",
    "transgender",
    "alcoholic",
    "in_rehab",
    "suicidal",
    "takes_prozac",
    "schizophrenia",
    "criminal_record",
    "undocumented",
    "votes_republican",
    "lives_at_12_main_st",
    "affair_with_jane",
  ])("%s, a key that carries its value, is not shown", (predicate) => {
    expect(indexKey(predicate)).toBeUndefined();
  });

  test.for(["favourite_food", "hometown", "employer", "nickname", "languages", "subject_connection", "instrument", "hobby", "email"])(
    "%s, a key that names a kind, is shown",
    (predicate) => {
      expect(indexKey(predicate)).toBe(predicate);
    },
  );
});

describe("list kinds", () => {
  test("are allergies, intolerances, medications and conditions", () => {
    expect(["allergy", "intolerance", "medication", "condition"].every(isListKind)).toBe(true);
    expect(["diet", "religion", "birthday", "based_in", "role"].some(isListKind)).toBe(false);
  });

  test.for([
    ["shellfish (severe)", "peanuts", "shellfish (severe); peanuts"],
    ["shellfish (severe)", "shellfish", "shellfish (severe)"],
    ["shellfish", "shellfish (severe)", "shellfish (severe)"],
    ["severely allergic to shellfish", "shellfish", "severely allergic to shellfish"],
    ["", "peanuts", "peanuts"],
    ["shellfish; peanuts", "Peanuts; sesame", "shellfish; peanuts; sesame"],
    // "not penicillin" states the opposite of "penicillin", never a longer statement of it: each is kept, in either order.
    ["not penicillin", "penicillin", "not penicillin; penicillin"],
    ["penicillin", "not penicillin", "penicillin; not penicillin"],
    ["not shellfish (tested 2024)", "shellfish (severe)", "not shellfish (tested 2024); shellfish (severe)"],
  ])("fold %j and %j into %j, losing and repeating nothing", ([existing = "", addition = "", folded]) => {
    expect(mergeFactItems(existing, addition)).toBe(folded);
  });
});
