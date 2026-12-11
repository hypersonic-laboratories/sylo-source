/**
 * The pretend session's `owner` world (`/mepedia?world=live-owner`, ./dev-notes): the pages an owner check walks, each with a written article.
 * Plain data over ./pretend's notes and ../pages/pretend-pages' pages, so a test can work its pages out from the notes as a signed-in build does.
 */
import type { NoteSubject } from "@sylo/protocol/client/frames";

import type { PretendNotes, PretendPage } from "../pages/pretend-pages";
import type { PretendNote } from "./pretend";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** An article of one line of lead and the rows a kind's template names, each row citing the subject's one fact. */
export function kindArticle(name: string, rows: readonly string[], lead: string) {
  return (notes: PretendNotes): string => {
    const cite = `[^n${notes.about(name)[0] ?? notes.unfiled()[0]}]`;
    return [...rows.map((row) => row.replace(/>$/, ` ${cite}>`)), "", lead.replace("{c}", cite)].join("\n");
  };
}

/** The `owner` world: a person with seven friends (a Connections group past five), a company, a place, an event, a pet and your Sylo's own page. */
const OWNER_SUBJECTS = {
  dora: { name: "Dora Reis", kind: "person" },
  ana: { name: "Ana Souza", kind: "person" },
  bea: { name: "Bea Costa", kind: "person" },
  caio: { name: "Caio Lima", kind: "person" },
  edu: { name: "Edu Nunes", kind: "person" },
  filipa: { name: "Filipa Rocha", kind: "person" },
  gil: { name: "Gil Matos", kind: "person" },
  helena: { name: "Helena Prado", kind: "person" },
  lumen: { name: "Lumen Works", kind: "org" },
  casa: { name: "Casa Lume", kind: "place" },
  wedding: { name: "Bea’s wedding", kind: "event" },
  biscuit: { name: "Biscuit", kind: "pet" },
  sylo: { name: "Your Sylo", kind: "concept" },
} as const satisfies Record<string, NoteSubject>;

/** Notes for the `owner` world, newest first: every one names the page it is about, and the pages it connects it to. */
export function ownerNotes(): PretendNote[] {
  const o = OWNER_SUBJECTS;
  return [
    { text: "Biscuit is your dog and inseparable from Dora", ago: 1 * HOUR, about: [o.dora, o.biscuit] },
    { text: "Ana Souza is your friend; Dora met her at school", ago: 2 * HOUR, about: [o.dora, o.ana] },
    { text: "Bea Costa is your friend; Dora and she have been friends since childhood", ago: 3 * HOUR, about: [o.dora, o.bea] },
    { text: "Caio Lima is your friend; Dora plays football with him on Sundays", ago: 4 * HOUR, about: [o.dora, o.caio] },
    { text: "Edu Nunes is your friend; Dora shares a flat with him", ago: 5 * HOUR, about: [o.dora, o.edu] },
    { text: "Filipa Rocha is your friend; Dora rows with her at the club", ago: 6 * HOUR, about: [o.dora, o.filipa] },
    { text: "Gil Matos is your friend; Dora goes to book club with him", ago: 7 * HOUR, about: [o.dora, o.gil] },
    { text: "Helena Prado is your neighbour; Dora asks her for gardening advice", ago: 8 * HOUR, about: [o.dora, o.helena] },
    { text: "Dora Reis is your cousin and a product designer at Lumen Works", ago: 9 * HOUR, about: [o.dora, o.lumen] },
    { text: "You eat at Casa Lume with Dora every other Friday", ago: 10 * HOUR, about: [o.dora, o.casa] },
    { text: "You know Dora is a bridesmaid at Bea’s wedding", ago: 11 * HOUR, about: [o.dora, o.wedding] },
    { text: "You go to Bea’s wedding on 6 June at Casa Lume", ago: 12 * HOUR, about: [o.wedding, o.bea, o.casa] },
    { text: "Ana will read at Bea’s wedding, which you attend", ago: 13 * HOUR, about: [o.wedding, o.ana] },
    { text: "Casa Lume only takes bookings by phone", ago: 14 * HOUR, about: [o.casa] },
    { text: "Lumen Works moved to the old tram depot and you visited", ago: 15 * HOUR, about: [o.lumen] },
    { text: "Ana Souza is a developer at Lumen Works and you know the team", ago: 16 * HOUR, about: [o.ana, o.lumen] },
    { text: "Your Sylo texts you each morning with what is on", ago: 17 * HOUR, about: [o.sylo] },
    { text: "Takes coffee black", by: "you", ago: 30 * DAY },
  ];
}

/** The pages of the `owner` world: the person (a workplace row, a pet, a partner-less friend list), a company, a place, an event and your Sylo. */
export function ownerPages(): PretendPage[] {
  const o = OWNER_SUBJECTS;
  return [
    {
      subject: o.dora,
      article: kindArticle(
        "Dora Reis",
        [
          "[fact subject_connection]: <Your cousin>",
          "[fact birthday]: <1991-04-09>",
          "[fact based_in]: <Porto>",
          "[fact role]: <Product designer>",
          "[fact workplace]: <[[org/lumen-works|Lumen Works]]>",
        ],
        "Dora is your cousin and a product designer at [[org/lumen-works|Lumen Works]].{c}",
      ),
      by: "sylo",
      ago: 1 * DAY,
    },
    {
      subject: o.lumen,
      article: kindArticle(
        "Lumen Works",
        ["[fact subject_connection]: <Where Dora works>", "[fact type]: <employer>", "[fact based_in]: <Porto>", "[fact since]: <2021-03>"],
        "Lumen Works is a design studio in Porto.{c}",
      ),
      by: "sylo",
      ago: 1 * DAY,
    },
    {
      subject: o.casa,
      article: kindArticle(
        "Casa Lume",
        ["[fact subject_connection]: <Dora’s Friday place>", "[fact type]: <restaurant>", "[fact location]: <Porto>"],
        "Casa Lume is a restaurant in Porto that takes bookings by phone.{c}",
      ),
      by: "sylo",
      ago: 1 * DAY,
    },
    {
      subject: o.wedding,
      article: kindArticle(
        "Bea’s wedding",
        ["[fact subject_connection]: <A wedding you are going to>", "[fact date]: <2027-06-06>", "[fact location]: <Casa Lume>", "[fact status]: <planned>"],
        "Bea’s wedding is on 6 June at Casa Lume.{c}",
      ),
      by: "sylo",
      ago: 1 * DAY,
    },
    {
      subject: o.sylo,
      article: kindArticle(
        "Your Sylo",
        ["[fact subject_connection]: <The one you text>", "[fact since]: <2026-10>", "[fact level]: <Learning your week>"],
        "Your Sylo texts you each morning with what is on.{c}",
      ),
      by: "sylo",
      ago: 1 * DAY,
    },
  ];
}
