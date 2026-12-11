// `sylo details`: the person's details (the commands spec, rules 166 to 169), the emails, phone numbers, postal addresses, names, birthday and ids
// (a passport, a frequent-flyer or loyalty number) that forms, bookings and orders ask for. Kept apart from notes, typed and perhaps labelled, with
// one primary of each type. A value is checked by its type's shape (`detailProblem`) and by where it came from (`unnamedDetail`, which every writer but the
// person in the app meets: a command's value is the person's own words, or what they had in view when they asked to keep it); a card's number is refused, as cards stay in the vault.
import { slugify } from "@sylo/mepedia/address";
import {
  type BookFor,
  type Detail,
  type DetailOutcome,
  type DetailType,
  detailLabel,
  detailTypes,
  type Gone,
  goneBy,
  type Held,
  MAX_DETAIL_COUNTRY,
  MAX_DETAIL_LABEL,
  MAX_DETAIL_VALUE,
  MAX_DETAILS,
  MAX_PEOPLE,
  MAX_PERSON_DETAILS,
  MAX_PERSON_NAME,
  MAX_RELATION,
  type Near,
  orderedDetails,
  type PersonChange,
  type PersonOutcome,
  parseValueGone,
  personNamedAmong,
  valueFoundInText,
} from "@sylo/protocol/client/details";
import { type Call, CommandError, defineCommand, defineNamespace, type Namespace } from "../command.ts";
import { contactsIfEmpty } from "../contacts-note.ts";
import type { AddedFor, DetailsBook, SyloContext } from "../context.ts";

/** The types a command may give: `other` is never one (an issuer, a country, a date, an order number is no detail of theirs), so the model is not offered it. */
const TYPES = detailTypes.filter((type) => type !== "other").join(", ");
const LONGEST = Math.max(...Object.values(MAX_DETAIL_VALUE));

const SHAPES: Readonly<Record<string, string>> = {
  email: "an email address, such as ana@example.com",
  phone: "a phone number of up to 15 digits, written as they wrote it, such as 07700 900123 or +44 7700 900123",
  birthday: "a date as YYYY-MM-DD, or --MM-DD without the year",
};

function book(call: Call<SyloContext>): DetailsBook {
  const details = call.ctx.store.details;
  if (details === undefined) {
    throw new CommandError({ code: "unavailable", message: "Their details can't be reached from here." });
  }
  return details;
}

/** One detail on one line: its id, type, label, expiry, whom it is for when `whose` says, whether it's the primary, and its value. */
function line(detail: Detail, whose?: string): string {
  const marks = [
    detail.label,
    detail.expires === undefined ? undefined : `expires ${detail.expires}`,
    detail.country,
    whose === undefined ? undefined : `for ${whose}`,
    detail.primary === true ? "primary" : undefined,
  ].filter((mark) => mark !== undefined);
  return `${detail.id} ${detail.type}${marks.length === 0 ? "" : ` (${marks.join(", ")})`}: ${detail.value}`;
}

/** The person `name` says among the people they book for: that name, in any case and spacing, and no other. A name that is only like one is the store's to refuse. */
function personNamed(people: readonly BookFor[], name: string): BookFor | undefined {
  return personNamedAmong(people, name).person;
}

/** When they took something away, as a day. */
const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);

/**
 * The refusal of a write that would bring back what they took out of Personal Info: they put it back themselves, in Personal Info; a command's `--back` is refused too. When it is that very value
 * they took out, under any label, the way out is not `--other` (it is not a different one); the value may still be used for what they ask now, as a command
 * takes it in its own flags, without being kept.
 */
function tookAway(held: Pick<Held, "what" | "at" | "value">): CommandError {
  if (held.value === true) {
    return new CommandError({
      code: "not_allowed",
      message: `They took this very value (${held.what}) out of Personal Info on ${dayOf(held.at)}, so it is not kept again, under any label.`,
      hint: "Using it for what they ask now is not keeping it: give it to the command that needs it and leave it out of their details. If they want it kept again, they put it back themselves in Personal Info.",
    });
  }
  return new CommandError({
    code: "not_allowed",
    message: `They took ${held.what} out of Personal Info on ${dayOf(held.at)}, so it is not kept again on its own.`,
    hint: "If they want it kept again, they put it back themselves in Personal Info. If this is a different one, add --other.",
  });
}

/** The refusal of a name that could be a person already kept: which one it is, is for the one who writes to say. */
function mightBe(name: string, near: Near): CommandError {
  return new CommandError({
    code: "invalid_flag_value",
    message: `${name} could be ${near.kept.map((each) => (each.relation === undefined ? `"${each.name}"` : `"${each.name}" (${each.relation})`)).join(" or ")}, already kept.`,
    hint: "Use the name as kept if it is them. If it is someone else, say so with --other.",
  });
}

/**
 * What they took away, for a list: the words of each mark and its day, never a value. The mark of a value says the same words as its kind's, so only one is told; what
 * is said of the values is that none comes back under another label.
 */
function takenLine(gone: readonly Gone[]): string {
  const marks = gone.filter((mark) => parseValueGone(mark.key) === undefined);
  const taken = marks.length === 0 ? [] : [`Taken out by them: ${marks.map((mark) => `${mark.what} (${dayOf(mark.at)})`).join("; ")}.`];
  return [...taken, ...(gone.length > marks.length ? ["A value they took out is not kept again under any label."] : [])].join(" ");
}

/** A person as the model reads them: their name, and who they are to them when that was said. */
const whoIs = (person: BookFor): string => (person.relation === undefined ? person.name : `${person.name} (${person.relation})`);

/** The kinds of detail a person has, as words: `2 emails` is not said, only which kinds, so a long list stays short. */
function kindsOf(details: readonly Detail[]): string {
  const kinds = [
    ...new Set(orderedDetails(details).map((detail) => (detail.type === "id" || detail.type === "other" ? (detail.label ?? detail.type) : detail.type))),
  ];
  return kinds.length === 0 ? "nothing yet" : kinds.join(", ");
}

/** The link to the person's Mepedia page: its address, `person/mia`, which is the same whatever page the Sylo has made or will make for them. */
function pageOf(name: string): string {
  return `person/${slugify(name)}`;
}

const noPerson = (name: string, people: readonly BookFor[], gone: readonly Gone[]): CommandError => {
  const mark = goneBy(gone, name);
  return new CommandError({
    code: "not_found",
    message:
      mark === undefined
        ? `They have not said they book for ${name}.`
        : `They took ${mark.what} out of Personal Info on ${dayOf(mark.at)}; nothing is kept for them.`,
    hint: people.length === 0 ? "Add one of their details with --for to start." : `Booked for: ${people.map((person) => person.name).join(", ")}.`,
  });
};

/** The words for a change to a person the rules refused (`applyPersonChange`), fixed and naming no value. */
function refusedPerson(outcome: Extract<PersonOutcome, { ok: false }>): never {
  switch (outcome.code) {
    case "full":
      throw new CommandError({
        code: "limit_reached",
        message: `They book for ${MAX_PEOPLE} people, the most there is room for.`,
        hint: "They can take one away in Personal Info, on their phone or computer.",
      });
    case "unknown":
      throw new CommandError({ code: "not_found", message: "No person has that id.", hint: "sylo details list shows the people they book for." });
    case "invalid":
      throw new CommandError({
        code: "invalid_flag_value",
        message: `--for is a name on one line of at most ${MAX_PERSON_NAME} characters, and --relation at most ${MAX_RELATION}.`,
        hint: "Give the name as they say it.",
      });
  }
}

/** The words for a change the rules refused (`applyDetailChange`), fixed and naming no value. */
function refused(outcome: Extract<DetailOutcome, { ok: false }>, type: string, country?: string): never {
  switch (outcome.code) {
    case "card":
      throw new CommandError({
        code: "not_allowed",
        message: "That is a payment card's number. Cards are kept in Wallet on their phone, never as a detail.",
        hint: "Tell them to add the card in Wallet. Don't save the number anywhere else.",
      });
    case "full":
      throw new CommandError({
        code: "limit_reached",
        message: `They keep ${MAX_DETAILS} details of their own and ${MAX_PERSON_DETAILS} for each person they book for, the most there is room for.`,
        hint: "Ask which one to remove, then sylo details remove --id <its id>.",
      });
    case "unknown":
      throw new CommandError({ code: "not_found", message: "No detail has that id.", hint: "sylo details list shows them with their ids." });
    case "invalid":
      if (country !== undefined && type !== "id" && type !== "phone") {
        // A country is no part of an email, a birthday or an address: what is wrong is the flag. (On a phone it is accepted and ignored, so a bad phone is told its shape below.)
        throw new CommandError({
          code: "invalid_flag_value",
          message: "--country is only for an id (the country that issued it) or a phone.",
          hint: "Leave --country off.",
        });
      }
      throw new CommandError({
        code: "invalid_flag_value",
        message: `--value isn't ${SHAPES[type] ?? "one line of text"}, or --label, --expires or --country is out of form or not for this type.`,
        hint: "Give the value as they said it, on one line. A label is a word or two, never the value; --expires is 2031, 2031-06 or 2031-06-30; --country and --expires are for an id.",
      });
  }
}

const given = (text: string | undefined): string | undefined => (text === undefined || text.trim() === "" ? undefined : text.trim());

/** Words for a type that a slip gives instead of the type, so the detail is kept under the type a form would look for. */
const TYPE_WORDS: Readonly<Record<string, DetailType>> = {
  "e-mail": "email",
  mail: "email",
  "email address": "email",
  mobile: "phone",
  "mobile phone": "phone",
  cell: "phone",
  "cell phone": "phone",
  telephone: "phone",
  landline: "phone",
  tel: "phone",
  "phone number": "phone",
  "street address": "address",
  dob: "birthday",
  "date of birth": "birthday",
  birthdate: "birthday",
  "full name": "name",
  "legal name": "name",
  "full legal name": "name",
};

const COMPOUND_TYPES: Readonly<Record<string, DetailType>> = { email: "email", phone: "phone", mobile: "phone", landline: "phone" };

const PLACES = /^(?:home|work|office|billing|shipping|delivery|mailing|postal|street|business|parents?|current|old|new)[\s-]+$/u;

/** A type named by the last word of `word` after others that say which (`work email`), and where that last word starts. */
function compoundType(word: string): { readonly type: DetailType; readonly at: number } | undefined {
  const at = Math.max(word.lastIndexOf(" "), word.lastIndexOf("-")) + 1;
  const tail = word.slice(at);
  // an address is a postal one only when what comes before says where (not an IP, a wallet or a MAC address)
  const postal = tail === "address" && PLACES.test(word.slice(0, at));
  const type = postal ? "address" : COMPOUND_TYPES[tail];
  return at === 0 || type === undefined ? undefined : { type, at };
}

/** What a compound word says before its type, as a label: "work" is Work. */
function labelFrom(before: string): string | undefined {
  const words = before.replace(/[\s-]+$/u, "").trim();
  const label = words === "" ? undefined : `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
  return label !== undefined && detailLabel.safeParse(label).success ? label : undefined;
}

/**
 * The type and label a command names. The commonest slip is a word that isn't a type given as one (`--type membership`, `--type mobile`, `--type "Known Traveler
 * Number"`) or no type at all beside a label, and no detail is dropped for it: a word for a type is read as that type, a document or membership as an `id`, and
 * any other word as an `id` labelled with it (what identifies them to an authority or programme). `other` is no type of theirs: it is refused, with the words that
 * say why (`unnamed`). A bare `--type` with nothing else to say what it is, or a word too long for a label, is refused with the types.
 */
function typeAndLabel(typed: string | undefined, labelled: string | undefined): { readonly type: DetailType; readonly label: string | undefined } {
  const [word, label] = [given(typed), given(labelled)];
  const lower = word?.toLowerCase();
  const known = detailTypes.find((type) => type === lower) ?? (lower === undefined ? undefined : TYPE_WORDS[lower]);
  if (known !== undefined) {
    return { type: known, label };
  }
  // "work email", "personal phone", "home address": the last word is the type and the ones before it say which, so a label is not asked for.
  const compound = lower === undefined ? undefined : compoundType(lower);
  if (compound !== undefined && word !== undefined) {
    return { type: compound.type, label: label ?? labelFrom(word.slice(0, compound.at)) };
  }
  if (word === undefined && label === undefined) {
    throw new CommandError({
      code: "missing_flag",
      message: `sylo details add needs --type.`,
      hint: `One of ${TYPES}; any other word is an id's label.`,
    });
  }
  if (label === undefined && !detailLabel.safeParse(word).success) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: `--type takes ${TYPES}.`,
      hint: "For a loyalty, membership or document number of theirs use id, with --label saying what it is.",
    });
  }
  return { type: "id", label: label ?? word };
}

/** The refusal of a value that came from nobody (made up, or taken from somewhere they never saw), or that is typed as something else: fixed words, never the value. */
function notTheirs(why: "other" | "says" | "nowhere" | "number"): CommandError {
  if (why === "number") {
    return new CommandError({
      code: "invalid_flag_value",
      message: "Nothing was saved: that phone number is not possible, its digits do not make a number of its country code.",
      hint: "Copy it exactly as they wrote it or were shown it, digit for digit, or ask them for it. Never add or change a country code.",
    });
  }
  return new CommandError(
    why === "other"
      ? {
          code: "not_allowed",
          message:
            "Nothing was saved: a value that is only something else (an issuer, a country, a date, an order, invoice or booking number) is no detail of theirs.",
          hint: "A number that identifies them to a company, programme or authority (loyalty, membership, account, policy, document): --type id with its --label. Anything else: leave it out, use it for now only.",
        }
      : {
          code: "invalid_flag_value",
          message: "Nothing was saved: that value is not in anything they said or were shown.",
          hint: "Keep it exactly as they wrote it (a phone number with no country code stays without one), or ask them for it. An order number is not kept.",
        },
  );
}

/** The refusal of an id or another detail with no label: what it is must be said. */
function labelNeeded(type: "id" | "other"): CommandError {
  return new CommandError({
    code: "missing_flag",
    message: `${type === "id" ? "An id" : "Another detail"} needs --label saying what it is.`,
    hint: type === "id" ? "Such as --label Passport." : 'Such as --label "Known Traveler Number".',
  });
}

/**
 * The address of each mail account they connected, the connection's own label, as an email they may use for a form and that is not kept.
 * None where the account list can't be read. Nothing is written to Personal Info by this, and no address is logged.
 */
export async function accountEmails(call: Call<SyloContext>): Promise<readonly string[]> {
  try {
    const held = (await call.ctx.connectors.accounts?.("mail", "read", call.signal)) ?? [];
    return [...new Set(held.filter((account) => account.state === "ready" && /^[^\s@]+@[^\s@]+$/u.test(account.label)).map((account) => account.label))];
  } catch (error) {
    call.signal.throwIfAborted();
    if (error instanceof CommandError) {
      return [];
    }
    throw error;
  }
}

async function accountLines(call: Call<SyloContext>, type: string | undefined): Promise<string[]> {
  const emails = type === undefined || type === "email" ? await accountEmails(call) : [];
  return emails.length === 0 ? [] : ["", ...emails.map((address) => `From their connected accounts (use as theirs; not kept): email: ${address}`)];
}

export const detailsList = defineCommand(
  {
    namespace: "details",
    action: "list",
    summary: "List their own details, or those of someone they book for: emails, phones, addresses, names, birthday, ids.",
    description:
      "What forms, bookings and orders ask for about them, with the primary of each type first. Use these, not notes, when you fill something in for them. When they book for someone else (a child, a partner, a parent), that person's details are kept apart under their name: list them with --for, and use theirs, never the person's own, to fill in a form for them. Without --for you get their own, and then the people they book for with the kinds of detail each has. What someone likes or avoids (a diet, a seat) stays a note about them, not a detail.",
    gate: "read",
    flags: [
      { name: "type", type: "string", description: "Only details of this type.", values: [...detailTypes] },
      {
        name: "for",
        type: "string",
        description: "Whose: the name of someone they book for, as sylo details list shows it. Leave off for their own.",
        maxLength: MAX_PERSON_NAME,
      },
    ],
    output: { maxChars: 6000 },
    examples: [
      { command: "sylo details list", description: "Their own, and who else they book for." },
      { command: "sylo details list --type address", description: "Their addresses, the primary first." },
      { command: "sylo details list --for Mia", description: "What they keep for Mia, such as her passport." },
    ],
  },
  async (flags, call: Call<SyloContext>) => {
    const kept = book(call);
    const [all, people, gone] = [await kept.list(), await kept.people(), await kept.gone()];
    const wanted = (detail: Detail): boolean => flags.type === undefined || detail.type === flags.type;
    const whom = given(flags.for);
    if (whom !== undefined) {
      const person = personNamed(people, whom);
      if (person === undefined) {
        throw noPerson(whom, people, gone);
      }
      const theirs = orderedDetails(
        all.filter((detail) => detail.for === person.id),
        people,
      ).filter(wanted);
      return theirs.length === 0
        ? `Nothing kept for ${whoIs(person)}${flags.type === undefined ? "" : ` of type ${flags.type}`} yet.`
        : `For ${whoIs(person)}:\n${theirs.map((detail) => line(detail)).join("\n")}`;
    }
    const own = orderedDetails(all.filter((detail) => detail.for === undefined)).filter(wanted);
    const lines = own.length === 0 ? [flags.type === undefined ? "No details kept yet." : `No ${flags.type} kept yet.`] : own.map((detail) => line(detail));
    if (people.length > 0 && flags.type === undefined) {
      lines.push(
        "",
        "People they book for (sylo details list --for <name>):",
        ...people.map((person) => `${person.id} ${whoIs(person)}: ${kindsOf(all.filter((detail) => detail.for === person.id))}`),
      );
    }
    if (gone.length > 0 && flags.type === undefined) {
      lines.push("", takenLine(gone));
    }
    lines.push(...(await accountLines(call, flags.type)));
    // Nothing kept at all: the person's contacts are not what is missing (this is where a search for someone ends). A list filtered by --type is no
    // such search: its emptiness says nothing of the contacts.
    lines.push(...contactsIfEmpty(own.length + people.length, call.offered, flags.type !== undefined));
    return lines.join("\n");
  },
);

/** The type, label, expiry and country a command gives, the type read as `typeAndLabel` reads it and an id or other detail refused with no label. */
function whatIsGiven(flags: {
  readonly type?: string | undefined;
  readonly label?: string | undefined;
  readonly expires?: string | undefined;
  readonly country?: string | undefined;
}): {
  readonly type: DetailType;
  readonly label: string | undefined;
  readonly expires: string | undefined;
  readonly country: string | undefined;
} {
  const [expires, country] = [given(flags.expires), given(flags.country)];
  const { type, label } = typeAndLabel(flags.type, flags.label);
  if ((type === "id" || type === "other") && label === undefined) {
    throw labelNeeded(type);
  }
  return { type, label, expires, country };
}

/** The fields of an object that are given: an absent one is left out, never undefined. */
function optional<T extends Record<string, string | undefined>>(fields: T): { [K in keyof T]?: string } {
  return Object.fromEntries(Object.entries(fields).filter(([, each]) => each !== undefined)) as { [K in keyof T]?: string };
}

/** What a kept detail answers: that it was kept, and what the store holds for the person now, read back so what is told of it comes from here and not from the chat. */
function saved(outcome: Extract<DetailOutcome, { ok: true }>, type: string, person: BookFor | undefined): string {
  const made = outcome.list.find((detail) => detail.id === outcome.id);
  const now = person === undefined ? "" : ` Kept for ${whoIs(person)} now: ${kindsOf(outcome.list.filter((detail) => detail.for === person.id))}.`;
  // No reminder exists for an expiry, and the model must not offer one on the strength of it.
  // An id's number is kept to be used: the model has said it can't type a passport into a booking form, taking it for a card's number it must not hold.
  // The words say only what not to claim; the save itself is shown by the conversation's card, never by the model's words (rule 169).
  const use =
    type === "id"
      ? " It is kept for forms and bookings: a booking is filled in from it (sylo details list). Never say you can't use it or that they must type it."
      : "";
  return `${outcome.same ? "Already kept" : "Saved"}: ${made === undefined ? type : line(made, person?.name)}${made?.expires === undefined ? "" : " (no reminder is set for it)"}${now}${use}`;
}

/**
 * The change to the people they book for that a detail for `whom` needs: a person not kept yet, or the one kept with the relation now said for them. None when the
 * person is kept as said (or the detail is their own), and then the detail alone is written.
 */
function personChange(same: BookFor | undefined, whom: string, relation: string | undefined): Extract<PersonChange, { readonly op: "person" }> | undefined {
  if (same !== undefined && (relation === undefined || relation === same.relation)) {
    return undefined;
  }
  // A person made now gets the page that is theirs; one already kept keeps the page they have (they may have linked another in the app), and their relation if none is said.
  const page = same === undefined ? pageOf(whom) : same.page;
  return {
    op: "person",
    ...(same === undefined ? {} : { id: same.id }),
    person: { name: same?.name ?? whom, ...(relation === undefined ? {} : { relation }), ...(page === undefined ? {} : { page }) },
  };
}

/** The words for a person the store refused (nothing was kept): what they took out, a name like one kept, or the rules'. */
function refusedForPerson(made: Extract<AddedFor, { readonly stage: "person" }>["outcome"], name: string): never {
  if (made.code === "taken_out") {
    throw tookAway(made);
  }
  if (made.code === "near") {
    throw mightBe(name, made);
  }
  return refusedPerson(made);
}

export const detailsAdd = defineCommand(
  {
    namespace: "details",
    action: "add",
    summary: "Save one of their own details.",
    description: `One detail they give as their own: an email, phone, address (where they live), name (legal name: label Legal), birthday, or id, what identifies them to a company or authority (a passport or licence with expiry and country, a tax, loyalty, membership, bank or utility number), labelled: "CityPower account number". Theirs if they give it or ask to keep it (a bill's, say). Never an order, invoice or booking number, nor an issuer, country, date or company address. A value for now only (an address to cc) is used, not kept. Say what is kept only from a result.`,
    gate: "write",
    flags: [
      {
        name: "type",
        type: "string",
        description: `${TYPES}. Any other word is an id's label.`,
        maxLength: 80,
      },
      {
        name: "value",
        type: "string",
        description: "The value alone, on one line: a birthday as YYYY-MM-DD, an id's number only.",
        required: true,
        maxLength: LONGEST,
      },
      {
        name: "label",
        type: "string",
        description: "What they said it is, a word or two: Work, Home, Passport. Needed for an id.",
        maxLength: MAX_DETAIL_LABEL,
      },
      { name: "expires", type: "string", description: "An id's expiry: 2031, 2031-06 or 2031-06-30.", maxLength: 10 },
      {
        name: "country",
        type: "string",
        description:
          "An id's issuing country (United Kingdom, GB). On a phone it is accepted and ignored: nothing is kept from it, and it is never a reason to add a country code.",
        maxLength: MAX_DETAIL_COUNTRY,
      },
      { name: "primary", type: "boolean", description: "Make it the one used first for its type." },
      {
        name: "for",
        type: "string",
        description: "Someone else they book for, named as they said it (Mia), no surname they didn't say. Off for their own.",
        maxLength: MAX_PERSON_NAME,
      },
      {
        name: "relation",
        type: "string",
        description: "With --for: who they are to them (daughter).",
        maxLength: MAX_RELATION,
      },
      { name: "confirmed", type: "boolean", description: "With --for: they gave or accepted the whole name, a guessed part included." },
      { name: "back", type: "boolean", description: "Never made by a command: what they took out, they put back themselves in Personal Info." },
      {
        name: "other",
        type: "boolean",
        description: "Not what they took out (a licence, not the passport), or with --for, not the kept person of a like name.",
      },
    ],
    output: { maxChars: 400 },
    examples: [{ command: 'sylo details add --type email --value "ana@example.com" --label Work', description: "A work email." }],
  },
  async (flags, call: Call<SyloContext>) => {
    const { type, label, expires, country } = whatIsGiven(flags);
    if (type === "other") {
      throw notTheirs("other");
    }
    const whom = given(flags.for);
    if (whom === undefined && given(flags.relation) !== undefined) {
      throw new CommandError({ code: "invalid_flag_value", message: "--relation goes with --for, naming who the detail is for." });
    }
    const kept = book(call);
    const value = flags.value.trim().replace(/\s*\n\s*/gu, ", ");
    const asked = { ...(flags.back === true ? { back: true } : {}), ...(flags.other === true ? { other: true } : {}) };
    const put = (person: BookFor | undefined) => ({
      op: "put" as const,
      detail: {
        type,
        value,
        ...optional({ label, expires, country: type === "phone" ? undefined : country }),
        ...(person === undefined ? {} : { for: person.id }),
      },
      ...(flags.primary ? { primary: true as const } : {}),
    });
    const same = whom === undefined ? undefined : personNamed(await kept.people(), whom);
    const change = whom === undefined ? undefined : personChange(same, whom, given(flags.relation));
    // A person they book for who is not kept yet, or whose relation it changes, is made with the detail as one write: checked whole and kept whole, never one without the other.
    const outcome =
      change === undefined
        ? { stage: "detail" as const, outcome: await kept.change(put(same), asked), person: same }
        : await kept.add(change, put(undefined), { ...asked, ...(flags.confirmed === true ? { confirmed: true } : {}) });
    if (outcome.stage === "person") {
      return refusedForPerson(outcome.outcome, whom ?? "");
    }
    return answered(outcome.outcome, type, outcome.person, country);
  },
);

/** What a save came to, in words: kept, or why not (what they took out, no words of theirs naming the value, or a rule of the store). */
function answered(outcome: Awaited<ReturnType<DetailsBook["change"]>>, type: string, person: BookFor | undefined, country?: string): string {
  if (outcome.ok) {
    return saved(outcome, type, person);
  }
  if (outcome.code === "taken_out") {
    throw tookAway(outcome);
  }
  if (outcome.code === "unnamed") {
    throw notTheirs(outcome.why);
  }
  return refused(outcome, type, country);
}

export const detailsRemove = defineCommand(
  {
    namespace: "details",
    action: "remove",
    summary: "Remove one of their details.",
    description:
      "Only when they ask for it to go, or a new one replaces it. Removed only in a conversation they are in. A person they book for is taken away by them in Personal Info, not here.",
    gate: "write",
    flags: [{ name: "id", type: "string", description: "The detail's id, from sylo details list.", required: true, maxLength: 12 }],
    output: { maxChars: 200 },
    examples: [{ command: "sylo details remove --id d-abcdefghij", description: "Remove an old address." }],
  },
  async (flags, call: Call<SyloContext>) => {
    if (flags.id.startsWith("p-")) {
      // Taking a person away takes up to 15 details with them, and shows nothing in the conversation: it is theirs to do in Personal Info, where the row says what goes.
      throw new CommandError({
        code: "not_allowed",
        message: "A person they book for is taken away by them, in Personal Info, with the details kept for them.",
        hint: "Tell them where; remove one of their details with its own id.",
      });
    }
    const kept = book(call);
    const was = (await kept.list()).find((detail) => detail.id === flags.id);
    const outcome = await kept.change({ op: "remove", id: flags.id });
    return outcome.ok ? removedLine(was) : answered(outcome, "", undefined);
  },
);

/**
 * What a removal answers: gone from their details, and, where a read of their history finds the value once it is marked (`valueFoundInText`), that earlier chats,
 * search and recall no longer show it. The value is still in this chat's history, so it is not to be said again.
 */
function removedLine(was: Detail | undefined): string {
  const found = was !== undefined && valueFoundInText(was.type, was.value);
  return found
    ? "Removed. It is gone from their details, and earlier chats, search and recall no longer show it. Don't repeat it from this chat either."
    : "Removed. It is gone from their details. Don't repeat it from this chat.";
}

export const DETAILS: Namespace<SyloContext> = defineNamespace({ name: "details", summary: "Their emails, phones, addresses, ids." }, [
  detailsAdd,
  detailsList,
  detailsRemove,
]);
