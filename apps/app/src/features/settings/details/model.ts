/**
 * The person's details (client protocol, rules 827 to 835), as the screen reads them: the emails, phone numbers, addresses, names, birthday, ids
 * (a passport, a frequent-flyer or loyalty number) and anything else that identifies them (a Known Traveler Number) that your Sylo fills into forms and bookings. This file is the pure part: details gather by type in
 * the protocol's order, each row says its value and under it the label and "Primary"; a draft is checked the way the server checks it, before it is
 * sent; a refusal becomes the state or the sentence the screen draws; and the words are made with the Sylo's name. No module here knows the app.
 *
 * A detail is the person's own content: it is shown as plain text and never put in a log.
 */
import { plural, t } from "@lingui/core/macro";
import {
  type BookFor,
  type Detail,
  type DetailCode,
  type DetailType,
  detailCountry,
  detailLabel,
  detailProblem,
  detailTypes,
  isCardDetail,
  isExpiry,
  MAX_DETAIL_COUNTRY,
  MAX_DETAIL_LABEL,
  MAX_DETAIL_VALUE,
  MAX_DETAILS,
  orderedDetails,
} from "@sylo/protocol/client/details";
import { i18n } from "@/i18n";

export type { BookFor, Detail, DetailType };
export { MAX_DETAIL_COUNTRY, MAX_DETAIL_LABEL, MAX_DETAIL_VALUE, MAX_DETAILS };

/** The heading of a type's group. */
// getters: each word is read when a screen draws it, so a change of language shows at once
export const GROUP_TITLE: Record<DetailType, string> = {
  get email() {
    return t`Email`;
  },
  get phone() {
    return t`Phone`;
  },
  get address() {
    return t`Address`;
  },
  get name() {
    return t`Name`;
  },
  get birthday() {
    return t`Birthday`;
  },
  get id() {
    return t`IDs`;
  },
  get other() {
    return t`Other`;
  },
};

/** What a new detail of a type is called when the person picks it. */
// getters: each word is read when a screen draws it, so a change of language shows at once
export const ADD_TITLE: Record<DetailType, string> = {
  get email() {
    return t`Email address`;
  },
  get phone() {
    return t`Phone number`;
  },
  get address() {
    return t`Postal address`;
  },
  get name() {
    return t`Name`;
  },
  get birthday() {
    return t`Birthday`;
  },
  get id() {
    return t`ID`;
  },
  get other() {
    return t`Something else`;
  },
};

/** The editor's value field, per type: its label, placeholder and what the keyboard offers. */
export const VALUE_FIELD: Record<DetailType, { label: string; placeholder: string; keyboard: "default" | "email-address" | "phone-pad" }> = {
  email: {
    get label() {
      return t`Email address`;
    },
    get placeholder() {
      return t`name@example.com`;
    },
    keyboard: "email-address",
  },
  phone: {
    get label() {
      return t`Phone number`;
    },
    get placeholder() {
      return t`+44 7700 900123`;
    },
    keyboard: "phone-pad",
  },
  address: {
    get label() {
      return t`Address`;
    },
    get placeholder() {
      return t`10 Example Street, London`;
    },
    keyboard: "default",
  },
  name: {
    get label() {
      return t`Name`;
    },
    get placeholder() {
      return t`Full legal name`;
    },
    keyboard: "default",
  },
  birthday: {
    get label() {
      return t`Birthday`;
    },
    get placeholder() {
      return t`1990-03-14`;
    },
    keyboard: "default",
  },
  id: {
    get label() {
      return t`Number or ID`;
    },
    get placeholder() {
      return t`Passport, frequent-flyer or loyalty number`;
    },
    keyboard: "default",
  },
  other: {
    get label() {
      return t`Number or text`;
    },
    get placeholder() {
      return t`Known Traveler Number, health number…`;
    },
    keyboard: "default",
  },
};

/** The quick label choices, per type; an ID's label is free text (Passport, Air Miles), so it has only a few suggestions. */
export const LABEL_CHOICES: Record<DetailType, readonly string[]> = {
  get email() {
    return [t`Personal`, t`Work`];
  },
  get phone() {
    return [t`Mobile`, t`Home`, t`Work`];
  },
  get address() {
    return [t`Home`, t`Work`];
  },
  get name() {
    return [t`Legal`, t`Nickname`];
  },
  get birthday() {
    return [];
  },
  get id() {
    return [t`Passport`, t`Driving licence`, t`Frequent flyer`, t`Loyalty`];
  },
  get other() {
    return [t`Known Traveler Number`, t`Redress number`];
  },
};

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

/** A birthday as people read it: "March 14, 1990", or "March 14" when the year isn't kept. Anything else is shown as it was kept. */
export function birthdayWords(value: string): string {
  const match = /^(?:(\d{4})-|--)(\d{2})-(\d{2})$/u.exec(value);
  const month = match === null ? undefined : MONTHS[Number(match[2]) - 1];
  if (match === null || month === undefined) {
    return value;
  }
  const day = Number(match[3]);
  if (i18n.locale !== "en") {
    const when = new Date(Date.UTC(match[1] === undefined ? 2000 : Number(match[1]), Number(match[2]) - 1, day));
    return i18n.date(when, { ...(match[1] === undefined ? {} : { year: "numeric" }), month: "long", day: "numeric", timeZone: "UTC" });
  }
  return match[1] === undefined ? `${month} ${day}` : `${month} ${day}, ${match[1]}`;
}

/** An id's expiry as people read it: "2031", "June 2031", or "June 30, 2031". Anything else is shown as it was kept. */
export function expiryWords(value: string): string {
  const match = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/u.exec(value);
  const month = match?.[2] === undefined ? undefined : MONTHS[Number(match[2]) - 1];
  if (match === null) {
    return value;
  }
  if (month === undefined) {
    return match[1] ?? value;
  }
  if (i18n.locale !== "en") {
    const when = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, match[3] === undefined ? 1 : Number(match[3])));
    return i18n.date(when, { year: "numeric", month: "long", ...(match[3] === undefined ? {} : { day: "numeric" }), timeZone: "UTC" });
  }
  return match[3] === undefined ? `${month} ${match[1]}` : `${month} ${Number(match[3])}, ${match[1]}`;
}

/** What a detail is shown as: a birthday in words, anything else as kept. */
export function shownValue(detail: Pick<Detail, "type" | "value">): string {
  return detail.type === "birthday" ? birthdayWords(detail.value) : detail.value;
}

/** A detail, ready to draw. */
export type DetailRow = {
  readonly id: string;
  readonly value: string;
  /** "Passport · Expires June 2031 · Primary", "Work · Primary", "Primary", "Work", or nothing. */
  readonly line: string | undefined;
  readonly primary: boolean;
};

export type DetailGroup = { readonly type: DetailType; readonly title: string; readonly rows: readonly DetailRow[] };

/** A detail as a row: its value, and under it the label, the expiry, the country and "Primary", with `first` ahead of them when it is given. */
function rowOf(detail: Detail, first?: string): DetailRow {
  const expires = detail.expires === undefined ? "" : expiryWords(detail.expires);
  const pieces = [
    first ?? detail.label,
    detail.expires === undefined ? undefined : t`Expires ${expires}`,
    detail.country,
    detail.primary === true ? t`Primary` : undefined,
  ].filter((piece): piece is string => piece !== undefined);
  return { id: detail.id, value: shownValue(detail), line: pieces.length === 0 ? undefined : pieces.join(" · "), primary: detail.primary === true };
}

/** The person's own details gathered by type in the protocol's order, the primary first; an empty group is left out. Another person's are in `peopleGroups`. */
export function detailGroups(list: readonly Detail[]): DetailGroup[] {
  const groups: DetailGroup[] = [];
  for (const detail of orderedDetails(list.filter((each) => each.for === undefined))) {
    const type = detailTypes.includes(detail.type) ? detail.type : "id";
    let group = groups.find((each) => each.type === type);
    if (group === undefined) {
      group = { type, title: GROUP_TITLE[type], rows: [] };
      groups.push(group);
    }
    (group.rows as DetailRow[]).push(rowOf(detail));
  }
  return groups;
}

/** What a kind of detail is called in a person's card, where the rows are not grouped by type: the label wins when there is one. */
// getters: each word is read when a screen draws it, so a change of language shows at once
const KIND_WORD: Record<DetailType, string> = {
  get email() {
    return t`Email`;
  },
  get phone() {
    return t`Phone`;
  },
  get address() {
    return t`Address`;
  },
  get name() {
    return t`Name`;
  },
  get birthday() {
    return t`Birthday`;
  },
  get id() {
    return t`ID`;
  },
  get other() {
    return t`Other`;
  },
};

/** Someone the person books for, ready to draw: their name, who they are to the person, the link to their Mepedia page and their details. */
export type PersonCard = {
  readonly id: string;
  readonly name: string;
  readonly relation: string | undefined;
  /** The address of their Mepedia page (`person/mia`), when one is linked. */
  readonly page: string | undefined;
  readonly rows: readonly DetailRow[];
};

/** The people they book for in the order kept, each with their details in the protocol's order, each row saying what it is (its label, else its kind). */
export function peopleCards(people: readonly BookFor[], list: readonly Detail[]): PersonCard[] {
  return people.map((person) => ({
    id: person.id,
    name: person.name,
    relation: person.relation,
    page: person.page,
    rows: orderedDetails(list.filter((detail) => detail.for === person.id)).map((detail) =>
      rowOf(detail, detail.label ?? KIND_WORD[detailTypes.includes(detail.type) ? detail.type : "id"]),
    ),
  }));
}

/** The count in Settings' row: "3 details", or nothing before the list is known or when it is empty. */
export function detailCount(count: number): string | undefined {
  return count === 0 ? undefined : plural(count, { one: "# detail", other: "# details" });
}

/** A draft of a detail in the editor: what the person typed. */
export type Draft = {
  readonly type: DetailType;
  readonly value: string;
  readonly label: string;
  readonly expires: string;
  readonly country: string;
  readonly primary: boolean;
};

/** Where a problem with a draft is said: next to the field it is about. */
export type DraftProblem = { readonly field: "value" | "label" | "expires" | "country"; readonly text: string };

/** The sentence for a value that isn't the type's shape (rule 828): what shape it takes. */
export function shapeWords(type: DetailType, value: string): string {
  if (value === "") {
    return t`Type it first`;
  }
  const most = MAX_DETAIL_VALUE[type];
  if ([...value].length > most) {
    return t`That’s too long. Use at most ${most} characters.`;
  }
  return shapeOf(type);
}

/** The shape a type's value takes, said as an instruction. */
function shapeOf(type: DetailType): string {
  switch (type) {
    case "email":
      return t`Enter an email address, like name@example.com`;
    case "phone":
      return t`Enter a phone number, like +44 7700 900123`;
    case "birthday":
      return t`Enter a date as 1990-03-14, or --03-14 without the year`;
    default:
      return t`Keep it to one line of plain text`;
  }
}

/** The sentence for a card number given as an ID (rule 833): cards stay in the vault. */
export const CARD_WORDS = () => t`That looks like a card number. Cards are kept in Wallet, not here.`;

/** The draft as it will be sent, or the first problem with it (the value before the label), checked as the server checks it. */
export function checkDraft(
  draft: Draft,
):
  | { readonly value: { readonly type: DetailType; readonly value: string; readonly label?: string; readonly expires?: string; readonly country?: string } }
  | DraftProblem {
  const value = draft.value.trim();
  const label = draft.label.trim();
  const expires = draft.type === "id" ? draft.expires.trim() : "";
  const country = draft.type === "id" ? draft.country.trim() : "";
  if (detailProblem(draft.type, value) !== undefined) {
    return { field: "value", text: shapeWords(draft.type, value) };
  }
  if (isCardDetail(draft.type, value)) {
    return { field: "value", text: CARD_WORDS() };
  }
  if (label !== "" && !detailLabel.safeParse(label).success) {
    const most = MAX_DETAIL_LABEL;
    return { field: "label", text: t`Use a word or two, at most ${most} characters` };
  }
  if (draft.type === "other" && label === "") {
    return { field: "label", text: t`Say what it is, like Known Traveler Number` };
  }
  if (country !== "" && !detailCountry.safeParse(country).success) {
    const most = MAX_DETAIL_COUNTRY;
    return { field: "country", text: t`Use a country’s name, at most ${most} characters` };
  }
  if (expires !== "" && !isExpiry(expires)) {
    return { field: "expires", text: t`Use a year, a month or a date, like 2031, 2031-06 or 2031-06-30` };
  }
  return {
    value: { type: draft.type, value, ...(label === "" ? {} : { label }), ...(expires === "" ? {} : { expires }), ...(country === "" ? {} : { country }) },
  };
}

/** Whether `checkDraft` found a problem. */
export function isProblem(checked: ReturnType<typeof checkDraft>): checked is DraftProblem {
  return "field" in checked;
}

/** The draft an existing detail opens as. */
export function draftOf(detail: Detail): Draft {
  return {
    type: detail.type,
    value: detail.value,
    label: detail.label ?? "",
    expires: detail.expires ?? "",
    country: detail.country ?? "",
    primary: detail.primary === true,
  };
}

/** A blank draft for a new detail: the first of its type is the primary whatever the person says, so the toggle starts on only then. */
export function blankDraft(type: DetailType, list: readonly Detail[]): Draft {
  return { type, value: "", label: "", expires: "", country: "", primary: !list.some((detail) => detail.for === undefined && detail.type === type) };
}

/** Whether `list` holds the max the protocol allows. */
export function isFull(list: readonly Detail[]): boolean {
  return list.filter((detail) => detail.for === undefined).length >= MAX_DETAILS;
}

/** Why no list: the screen's state for a refusal. A code a later minor adds reads as unavailable. */
export type Problem = "sealed" | "busy" | "unavailable" | "offline" | "unsupported";

/** What became of an ask that got no list: a refusal from `details` itself (`code`), or a `journal_result`'s outcome. */
export function problemOf(answer: { outcome?: "refused" | "offline" | "unsupported"; code?: string | undefined }): Problem {
  if (answer.outcome === "offline") return "offline";
  if (answer.outcome === "unsupported") return "unsupported";
  switch (answer.code) {
    case "no_keys":
      return "sealed";
    case "busy":
      return "busy";
    default:
      return "unavailable";
  }
}

/** What each problem says, and whether Try again can help. */
export function problemWords(name: string): Record<Problem, { title: string; line: string; again: boolean }> {
  return {
    sealed: { title: t`Personal Info is locked`, line: t`Open the app on your phone to unlock ${name}, then try again.`, again: true },
    offline: { title: t`You’re offline`, line: t`Personal Info shows when you’re back online.`, again: true },
    busy: { title: t`${name} is busy`, line: t`Try again in a moment.`, again: true },
    unavailable: { title: t`Personal Info isn’t available right now`, line: t`Try again in a moment.`, again: true },
    unsupported: { title: t`${name} needs an update`, line: t`Update ${name} to keep your Personal Info.`, again: false },
  };
}

/** What became of a change: why it didn't go through, as a code the server gave or `offline` when no answer came. */
export type Failure = DetailCode | "offline" | "unsupported";

/** The sentence for a change that didn't go through. `type` is the type of the detail it was about, to say the shape an `invalid` wanted. */
export function failureWords(failure: Failure, name: string, type?: DetailType): string {
  const most = MAX_DETAILS;
  switch (failure) {
    case "card":
      return CARD_WORDS();
    case "invalid":
      return type === undefined ? t`That isn’t a value this detail can hold.` : shapeOf(type);
    case "full":
      return t`You can keep up to ${most} details. Remove one first.`;
    case "unknown":
      return t`That detail is already gone.`;
    case "no_keys":
      return t`Open the app on your phone to unlock ${name}, then try again.`;
    case "busy":
      return t`${name} is busy. Try again in a moment.`;
    case "offline":
      return t`Couldn’t reach ${name}. Try again when you’re back online.`;
    case "unsupported":
      return t`${name} needs an update to keep your Personal Info.`;
    default:
      return t`Couldn’t save that. Try again in a moment.`;
  }
}

/** The words under a label field: an ID says what it is; any other label is optional, shown with its first choices. */
function labelHelper(type: DetailType): string {
  if (type === "id") return t`What it is, like Passport or the airline`;
  if (type === "other") return t`What it is, like Known Traveler Number`;
  const choices = LABEL_CHOICES[type].slice(0, 2);
  const [one, two] = choices;
  if (one === undefined) return t`Optional`;
  return two === undefined ? t`Optional, like ${one}` : t`Optional, like ${one} or ${two}`;
}

/** The heading of an edit page, per type ("Edit email", "Edit ID", "Edit detail"). */
function editTitle(type: DetailType): string {
  switch (type) {
    case "email":
      return t`Edit email`;
    case "phone":
      return t`Edit phone`;
    case "address":
      return t`Edit address`;
    case "name":
      return t`Edit name`;
    case "birthday":
      return t`Edit birthday`;
    case "id":
      return t`Edit ID`;
    default:
      return t`Edit detail`;
  }
}

/** The heading of an add page, per type ("Add email address", "Add ID"). */
function newTitle(type: DetailType): string {
  switch (type) {
    case "email":
      return t`Add email address`;
    case "phone":
      return t`Add phone number`;
    case "address":
      return t`Add postal address`;
    case "name":
      return t`Add name`;
    case "birthday":
      return t`Add birthday`;
    case "id":
      return t`Add ID`;
    default:
      return t`Add something else`;
  }
}

/** Every word the screens say, made with the Sylo's name. */
export function detailsWords(name: string) {
  const most = MAX_DETAILS;
  return {
    title: t`Personal Info`,
    row: t`Personal Info`,
    rowLine: t`Emails, phones, addresses`,
    rowHint: t`What fills forms and bookings`,
    empty: t`Tell ${name} your email, phone or address in chat, or add them here. It uses them to fill forms and bookings for you.`,
    loading: t`Loading Personal Info`,
    footer: t`Passwords stay in Logins, and cards in Wallet.`,
    add: t`Add a detail`,
    addTitle: t`Add a detail`,
    addPick: t`What are you adding?`,
    editTitle,
    newTitle,
    labelField: t`Label`,
    countryField: t`Country`,
    countryHelper: t`Optional: who issued it`,
    expiresField: t`Expires`,
    expiresHelper: t`Optional: a year, a month or a date`,
    labelHelper,
    primary: t`Use first`,
    primaryLine: t`Used first for this type, when a form asks`,
    save: t`Save`,
    cancel: t`Cancel`,
    delete: t`Delete`,
    full: t`You can keep up to ${most} details. Remove one to add another.`,
    peopleTitle: t`People you book for`,
    peopleNote: t`${name} uses these when it books for them, never your own. Tell ${name} in chat to add someone.`,
    personHeading: (card: { readonly name: string; readonly relation?: string | undefined }) => {
      const who = card.name;
      const relation = card.relation;
      return relation === undefined ? who : t`${who} · ${relation}`;
    },
    personEmpty: (who: string) => t`Nothing kept for ${who} yet.`,
    pageRow: (who: string) => t`${who}’s page`,
    pageHint: t`Opens their page in Mepedia`,
    removePerson: (who: string) => t`Remove ${who}`,
    removeSure: (who: string) => t`Tap again to remove ${who} and their details`,
    gone: t`This detail is gone.`,
  };
}

/** The person's own details out of every detail kept: those not kept for someone they book for (rule 1017). What every view of the owner's details reads. */
export function ownDetails(list: readonly Detail[]): Detail[] {
  return list.filter((detail) => detail.for === undefined);
}

/** The person's birthday as their details keep it: the primary of the type, else the first, never one kept for someone they book for. None when they keep none. */
export function ownBirthday(list: readonly Detail[]): string | undefined {
  const birthdays = ownDetails(list).filter((detail) => detail.type === "birthday");
  return (birthdays.find((detail) => detail.primary === true) ?? birthdays[0])?.value;
}
