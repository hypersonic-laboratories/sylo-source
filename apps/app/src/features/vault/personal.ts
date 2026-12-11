import { t } from "@lingui/core/macro";
/**
 * The personal details a task may ask for (client protocol, rule 978), as one form and as the person's details book (rules 827 to 835). Pure:
 * which details each field is, what a saved list prefills, which changes a save sends, and what is wrong with a draft before it is sent.
 *
 *   const form = prefill(details);                       // what the book holds, as the form's text
 *   const problems = checkForm(form, fields);            // {} when it can be saved
 *   const changes = changesFor(details, form, fields);   // the puts (and removes) for what differs, nothing for what is the same
 *
 * The nine fields map onto typed details by label, so a task reads them back with `sylo details list`:
 *   name      three names: "Legal first name", "Legal middle name", "Legal last name" (one name labelled "Legal" prefills by splitting it)
 *   dob       the primary birthday          gender   an `other` labelled "Gender (as on ID)"
 *   ktn       an `other` labelled "Known Traveler Number"      redress   an `other` labelled "Redress number"
 *   passport  an `id` labelled "Passport": its number, country and expiry
 *   phone, email  the primary of each       address  the address labelled "Home"
 *
 * A detail is the person's own content: nothing here logs one.
 */
import {
  type Detail,
  type DetailChange,
  type DetailInput,
  type DetailType,
  detailCountry,
  detailProblem,
  isCardDetail,
  isExpiry,
  MAX_DETAIL_COUNTRY,
} from "@sylo/protocol/client/details";
import { type VaultDetailsField, vaultDetailsFields } from "@sylo/protocol/client/vault-requests";

import { CARD_WORDS, shapeWords } from "../settings/details/model";

export type { VaultDetailsField };

/** What each field is called, in the words the card and the form share. */
export const FIELD_NAME: Record<VaultDetailsField, string> = {
  get name() {
    return t`Legal name`;
  },
  get dob() {
    return t`Date of birth`;
  },
  get gender() {
    return t`Gender`;
  },
  get ktn() {
    return t`Known Traveler Number`;
  },
  get redress() {
    return t`Redress number`;
  },
  get passport() {
    return t`Passport`;
  },
  get phone() {
    return t`Phone number`;
  },
  get email() {
    return t`Email address`;
  },
  get address() {
    return t`Home address`;
  },
};

/** The fields only a trip needs: any of them in an ask makes it a request for travel details. */
const TRAVEL: ReadonlySet<VaultDetailsField> = new Set<VaultDetailsField>(["gender", "ktn", "redress", "passport"]);

export function isTravel(fields: readonly VaultDetailsField[]): boolean {
  return fields.some((field) => TRAVEL.has(field));
}

/** "Legal name, Date of birth and Known Traveler Number"-style list, in the form's own order. */
export function fieldsInWords(fields: readonly VaultDetailsField[]): string {
  return inOrder(fields)
    .map((field) => FIELD_NAME[field])
    .join(", ");
}

function inOrder(fields: readonly VaultDetailsField[]): VaultDetailsField[] {
  return vaultDetailsFields.filter((field) => fields.includes(field));
}

/** The route param for a list of fields, and back: an unknown or empty list is all nine (Settings opens the form with everything). */
export function fieldsParam(fields: readonly VaultDetailsField[]): string {
  return inOrder(fields).join(",");
}

export function fieldsFromParam(param: string | undefined): VaultDetailsField[] {
  const asked = (param ?? "").split(",").flatMap((each) => vaultDetailsFields.filter((field) => field === each.trim()));
  const known = inOrder(asked);
  return known.length === 0 ? [...vaultDetailsFields] : known;
}

/** The form's text boxes. */
export const FORM_KEYS = [
  "first",
  "middle",
  "last",
  "dob",
  "gender",
  "ktn",
  "redress",
  "passport",
  "passportCountry",
  "passportExpires",
  "phone",
  "email",
  "address",
] as const;
export type FormKey = (typeof FORM_KEYS)[number];
export type PersonalForm = Record<FormKey, string>;

export const BLANK_FORM: PersonalForm = {
  first: "",
  middle: "",
  last: "",
  dob: "",
  gender: "",
  ktn: "",
  redress: "",
  passport: "",
  passportCountry: "",
  passportExpires: "",
  phone: "",
  email: "",
  address: "",
};

/** The boxes a field is made of. */
export const FIELD_KEYS: Record<VaultDetailsField, readonly FormKey[]> = {
  name: ["first", "middle", "last"],
  dob: ["dob"],
  gender: ["gender"],
  ktn: ["ktn"],
  redress: ["redress"],
  passport: ["passport", "passportCountry", "passportExpires"],
  phone: ["phone"],
  email: ["email"],
  address: ["address"],
};

const LABEL = {
  first: "Legal first name",
  middle: "Legal middle name",
  last: "Legal last name",
  legal: "Legal",
  gender: "Gender (as on ID)",
  ktn: "Known Traveler Number",
  redress: "Redress number",
  passport: "Passport",
  home: "Home",
} as const;

const same = (a: string | undefined, b: string) => a !== undefined && a.trim().toLowerCase() === b.toLowerCase();

/**
 * The detail of `type` labelled `label`, whatever the case. Never one kept for someone they book for (rule 1017): this form is the person's own, and the store
 * hands it their own details alone (`useDetails().details`); a second guard here keeps a list that holds more from ever filling, counting or removing another's.
 */
function labelled(list: readonly Detail[], type: DetailType, label: string): Detail | undefined {
  return list.find((detail) => detail.for === undefined && detail.type === type && same(detail.label, label));
}

/** The primary of `type`, else the first kept, among the person's own. */
function primaryOf(list: readonly Detail[], type: DetailType): Detail | undefined {
  const all = list.filter((detail) => detail.for === undefined && detail.type === type);
  return all.find((detail) => detail.primary === true) ?? all[0];
}

/** "Ana Maria Example" as first, middle and last: the first word, the last word, and what is between. */
export function splitName(full: string): { first: string; middle: string; last: string } {
  const words = full.trim().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return { first: "", middle: "", last: "" };
  if (words.length === 1) return { first: words[0] ?? "", middle: "", last: "" };
  return { first: words[0] ?? "", middle: words.slice(1, -1).join(" "), last: words[words.length - 1] ?? "" };
}

/** The form's text from what the book holds. */
export function prefill(list: readonly Detail[]): PersonalForm {
  const first = labelled(list, "name", LABEL.first);
  const middle = labelled(list, "name", LABEL.middle);
  const last = labelled(list, "name", LABEL.last);
  const single = first === undefined && middle === undefined && last === undefined ? labelled(list, "name", LABEL.legal) : undefined;
  const split = single === undefined ? undefined : splitName(single.value);
  const passport = labelled(list, "id", LABEL.passport);
  return {
    first: first?.value ?? split?.first ?? "",
    middle: middle?.value ?? split?.middle ?? "",
    last: last?.value ?? split?.last ?? "",
    dob: primaryOf(list, "birthday")?.value ?? "",
    gender: labelled(list, "other", LABEL.gender)?.value ?? "",
    ktn: labelled(list, "other", LABEL.ktn)?.value ?? "",
    redress: labelled(list, "other", LABEL.redress)?.value ?? "",
    passport: passport?.value ?? "",
    passportCountry: passport?.country ?? "",
    passportExpires: passport?.expires ?? "",
    phone: primaryOf(list, "phone")?.value ?? "",
    email: primaryOf(list, "email")?.value ?? "",
    address: labelled(list, "address", LABEL.home)?.value ?? "",
  };
}

/** How many of the nine are in the book (the Vault's row says it). */
export function savedCount(list: readonly Detail[]): number {
  const form = prefill(list);
  // a passport counts by its number: a country or an expiry alone is not one
  return vaultDetailsFields.filter((field) =>
    (field === "passport" ? [form.passport] : FIELD_KEYS[field].map((key) => form[key])).some((value) => value.trim() !== ""),
  ).length;
}

/** A date as it is typed: digits only, grouped YYYY-MM-DD as far as they go. A date given without a year (--03-14) is left as it is. */
export function formatDate(text: string): string {
  if (text.startsWith("--")) return text.slice(0, 7);
  const digits = text.replace(/\D/gu, "").slice(0, 8);
  const parts = [digits.slice(0, 4), digits.slice(4, 6), digits.slice(6, 8)].filter(Boolean);
  const dashed = parts.join("-");
  // a dash typed after a whole year or month stays, so the next digit lands in its group
  return text.endsWith("-") && parts.length < 3 && parts[parts.length - 1]?.length === (parts.length === 1 ? 4 : 2) ? `${dashed}-` : dashed;
}

export type Problems = Partial<Record<FormKey, string>>;

const MISSING: Partial<Record<FormKey, string>> = {
  get first() {
    return t`Type your first name as it is on your ID.`;
  },
  get last() {
    return t`Type your last name as it is on your ID.`;
  },
  get passport() {
    return t`Type the passport number.`;
  },
};

/** What is wrong with the asked fields, by box. A box left empty is fine, except the part of a name or passport that a typed part needs. */
export function checkForm(form: PersonalForm, fields: readonly VaultDetailsField[]): Problems {
  const problems: Problems = {};
  const typed = (key: FormKey) => form[key].trim();
  const shaped = (key: FormKey, type: DetailType) => {
    const value = typed(key);
    if (value === "") return;
    if (detailProblem(type, value) !== undefined) problems[key] = shapeWords(type, value);
    else if (isCardDetail(type, value)) problems[key] = CARD_WORDS();
  };
  for (const field of inOrder(fields)) {
    if (field === "name") {
      const any = typed("first") !== "" || typed("middle") !== "" || typed("last") !== "";
      if (any && typed("first") === "") problems.first = MISSING.first as string;
      if (any && typed("last") === "") problems.last = MISSING.last as string;
      for (const key of FIELD_KEYS.name) shaped(key, "name");
    } else if (field === "dob") {
      shaped("dob", "birthday");
    } else if (field === "passport") {
      const any = typed("passport") !== "" || typed("passportCountry") !== "" || typed("passportExpires") !== "";
      if (any && typed("passport") === "") problems.passport = MISSING.passport as string;
      else shaped("passport", "id");
      const country = typed("passportCountry");
      if (country !== "" && !detailCountry.safeParse(country).success)
        problems.passportCountry = t`Use a country’s name, at most ${MAX_DETAIL_COUNTRY} characters.`;
      const expires = typed("passportExpires");
      if (expires !== "" && !isExpiry(expires)) problems.passportExpires = t`Use a year, a month or a date, like 2031, 2031-06 or 2031-06-30.`;
    } else if (field === "phone" || field === "email") {
      shaped(field, field);
    } else if (field === "address") {
      shaped("address", "address");
    } else {
      shaped(field, "other");
    }
  }
  // the date's own words are the form's, not the book's: "a date as YYYY-MM-DD" says what to type
  if (problems.dob !== undefined && typed("dob") !== "") problems.dob = t`Type the date as 1990-03-14.`;
  return problems;
}

/** Whether any asked box has something in it: a save with nothing typed has nothing to hand the task. */
export function hasAnything(form: PersonalForm, fields: readonly VaultDetailsField[]): boolean {
  return fields.some((field) => FIELD_KEYS[field].some((key) => form[key].trim() !== ""));
}

type Slot = {
  readonly key: FormKey;
  readonly type: DetailType;
  readonly label: string | undefined;
  readonly find: (list: readonly Detail[]) => Detail | undefined;
};

const SLOTS: Record<Exclude<VaultDetailsField, "passport">, readonly Slot[]> = {
  name: [
    { key: "first", type: "name", label: LABEL.first, find: (list) => labelled(list, "name", LABEL.first) },
    { key: "middle", type: "name", label: LABEL.middle, find: (list) => labelled(list, "name", LABEL.middle) },
    { key: "last", type: "name", label: LABEL.last, find: (list) => labelled(list, "name", LABEL.last) },
  ],
  dob: [{ key: "dob", type: "birthday", label: undefined, find: (list) => primaryOf(list, "birthday") }],
  gender: [{ key: "gender", type: "other", label: LABEL.gender, find: (list) => labelled(list, "other", LABEL.gender) }],
  ktn: [{ key: "ktn", type: "other", label: LABEL.ktn, find: (list) => labelled(list, "other", LABEL.ktn) }],
  redress: [{ key: "redress", type: "other", label: LABEL.redress, find: (list) => labelled(list, "other", LABEL.redress) }],
  phone: [{ key: "phone", type: "phone", label: undefined, find: (list) => primaryOf(list, "phone") }],
  email: [{ key: "email", type: "email", label: undefined, find: (list) => primaryOf(list, "email") }],
  address: [{ key: "address", type: "address", label: LABEL.home, find: (list) => labelled(list, "address", LABEL.home) }],
};

/**
 * The changes a save sends for the asked fields: a put for each box that differs from what the book holds (naming the detail it replaces, and
 * keeping its label), a remove for a box cleared, nothing for one that is the same. A name saved in three parts takes the one "Legal" name's place.
 */
export function changesFor(list: readonly Detail[], form: PersonalForm, fields: readonly VaultDetailsField[]): DetailChange[] {
  const changes: DetailChange[] = [];
  const held = prefill(list);
  for (const field of inOrder(fields)) {
    if (field === "passport") {
      const number = form.passport.trim();
      const country = form.passportCountry.trim();
      const expires = form.passportExpires.trim();
      const kept = labelled(list, "id", LABEL.passport);
      if (number === "") {
        if (kept !== undefined) changes.push({ op: "remove", id: kept.id });
      } else if (kept === undefined || kept.value !== number || (kept.country ?? "") !== country || (kept.expires ?? "") !== expires) {
        const detail: DetailInput = {
          type: "id",
          value: number,
          label: LABEL.passport,
          ...(country === "" ? {} : { country }),
          ...(expires === "" ? {} : { expires }),
        };
        changes.push({ op: "put", ...(kept === undefined ? {} : { id: kept.id }), detail });
      }
      continue;
    }
    // a name saved as it was read (even when it was only split from one "Legal" name) changes nothing
    if (field === "name" && SLOTS.name.every((slot) => form[slot.key].trim() === held[slot.key])) continue;
    for (const slot of SLOTS[field]) {
      const value = form[slot.key].trim();
      const kept = slot.find(list);
      if (value === "") {
        if (kept !== undefined) changes.push({ op: "remove", id: kept.id });
      } else if (kept === undefined || kept.value !== value) {
        const label = kept === undefined ? slot.label : kept.label;
        const detail: DetailInput = { type: slot.type, value, ...(label === undefined ? {} : { label }) };
        changes.push({ op: "put", ...(kept === undefined ? {} : { id: kept.id }), detail });
      }
    }
    if (field === "name") {
      // saved as three parts, the one name they were split from would read as a second, older name
      const legacy = labelled(list, "name", LABEL.legal);
      if (legacy !== undefined && SLOTS.name.every((slot) => slot.find(list) === undefined)) changes.push({ op: "remove", id: legacy.id });
    }
  }
  return changes;
}

/** What a write came to: the store's own result. */
export type WriteResult = { readonly ok: true } | { readonly ok: false; readonly failure: string };

export type PasskeyOutcome = "ok" | "failed" | "cancelled" | "unable";

/**
 * The device's check of the person before a Personal Info save: it passes with no passkey prompt, for the form in Settings and for a card still pending;
 * a login, a card and the autonomy level never reach this function and keep theirs.
 */
export async function personalCheck(): Promise<PasskeyOutcome> {
  return "ok";
}

/** What a save came to. `checked` is a device check that did not pass (nothing was written); `failed` is a write that did not go through. */
export type SaveOutcome =
  | { readonly kind: "saved"; readonly written: number }
  | { readonly kind: "checked"; readonly result: Exclude<PasskeyOutcome, "ok"> }
  | { readonly kind: "failed"; readonly failure: string; readonly written: number };

/**
 * The save flow, in its order: the device's check of the person first (a result other than ok writes nothing), then each change one at a time,
 * stopping at the first that fails; `done` is called only when every write went through, so a task never starts on half a save.
 */
export async function savePersonal(input: {
  readonly changes: readonly DetailChange[];
  readonly check: () => Promise<PasskeyOutcome>;
  readonly write: (change: DetailChange) => Promise<WriteResult>;
  readonly done?: () => void;
}): Promise<SaveOutcome> {
  const checked = await input.check();
  if (checked !== "ok") return { kind: "checked", result: checked };
  let written = 0;
  for (const change of input.changes) {
    const result = await input.write(change);
    if (!result.ok) return { kind: "failed", failure: result.failure, written };
    written += 1;
  }
  input.done?.();
  return { kind: "saved", written };
}
