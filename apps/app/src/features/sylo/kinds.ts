/**
 * Which kind glyph a row gets (ui/KindDisc): the founder's library of icons for the Journal,
 * Approvals and Routines, starting with 20 common kinds and growing slowly; anything else keeps
 * its letter disc (or its plain glyph), as before.
 *
 * In the real app the pod tags each errand with its kind (facts, not presentation).
 * In this preview the words decide, in this order:
 *
 *   1. the words, title first, then what it's about: "passport" → passport, "refund" → receipt …
 *   2. the page it's about in Mepedia (a pet's page → paw)
 *   3. the site it was done on (tap.pt → flight, opentable.com → dining …)
 *
 *   kindFor({ title: 'Maya’s passport renewal' })                    // 'passport'
 *   kindFor({ title: 'Lisbon, Oct 12–15', site: 'skyscanner.net' })  // 'flight'
 *   kindFor({ title: 'Find a babysitter' })                           // undefined: the letter disc
 *
 * The order of WORDS is the tie-break: the more particular kind first ("Send your travel expenses"
 * is a receipt before it's an envelope; "Order contact lenses" is an eye before it's a package).
 */
import type { KindGlyphId } from "@/design/glyphs/sylo-kinds";
import type { Kind as PageKind } from "@/features/mepedia/types";

const WORDS: [KindGlyphId, RegExp][] = [
  ["passport", /\bpassports?\b/i],
  ["receipt", /\b(refunds?|expenses?|receipts?|invoices?|reimburse\w*)\b/i],
  ["tooth", /\b(dentist|dental|teeth|tooth|orthodont\w*)\b/i],
  ["eye", /\b(contact lens(es)?|lenses|glasses|optometrist|eye (exam|doctor))\b/i],
  ["pill", /\b(pills?|medication|medicine|prescriptions?|vitamins?)\b/i],
  ["health", /\b(doctor|physio\w*|clinic|check-?ups?|hospital|blood test)\b/i],
  ["dining", /\b(dinner|lunch|breakfast|brunch|restaurants?|table for|reservations?)\b/i],
  ["flight", /\b(flights?|fly|flying|airlines?|airport|red-?eyes?|boarding pass)\b/i],
  ["hotel", /\b(hotels?|airbnb|motel|resort)\b/i],
  ["car", /\b(car|cars|uber|lyft|taxi|rental car|oil change|tires?)\b/i],
  ["ticket", /\b(tickets?|concerts?|gigs?|playoffs?|theatre|theater)\b/i],
  ["gift", /\b(birthdays?|gifts?|presents?|anniversary)\b/i],
  ["wrench", /\b(plumb\w*|repairs?|fix|fixed|electrician|handyman|leak\w*)\b/i],
  ["package", /\b(deliver\w*|packages?|parcels?|shipping|shipments?|returns?)\b/i],
  ["tag", /(\bunder \$|\bprices?\b|\bdeals?\b|\bsale\b|\bdiscount\w*|\bcheaper\b)/i],
  ["run", /\b(run|runs|running|jog\w*|marathon|gym|workouts?|yoga|swim\w*)\b/i],
  ["paw", /\b(dogs?|cats?|pets?|vet|puppy|kitten|kennel)\b/i],
  ["home", /\b(rent|lease|landlord|utilities|moving|apartment|house)\b/i],
  ["envelope", /\b(emails?|send|reply|messages?|letters?|invites?)\b/i],
  ["calendar", /\b(appointments?|meetings?|reschedule|schedule)\b/i],
];

/** Sites whose kind is plain (the pod would know; the sample story's sites, and the big ones). */
const SITES: Record<string, KindGlyphId> = {
  "tap.pt": "flight",
  "aircanada.com": "flight",
  "skyscanner.net": "flight",
  "expedia.com": "flight",
  "kayak.com": "flight",
  "booking.com": "hotel",
  "airbnb.com": "hotel",
  "hotels.com": "hotel",
  "opentable.com": "dining",
  "resy.com": "dining",
  "bloordental.ca": "tooth",
  "homestars.com": "wrench",
  "clearly.ca": "eye",
  "ticketmaster.ca": "ticket",
  "ticketmaster.com": "ticket",
  "uber.com": "car",
  "lyft.com": "car",
};

/** Mepedia page kinds whose glyph is plain. */
const PAGES: Partial<Record<PageKind, KindGlyphId>> = { pet: "paw" };

export function kindFor({ title, about, site, pageKind }: { title: string; about?: string; site?: string; pageKind?: PageKind }): KindGlyphId | undefined {
  for (const text of [title, about]) {
    if (!text) continue;
    const hit = WORDS.find(([, re]) => re.test(text));
    if (hit) return hit[0];
  }
  if (pageKind && PAGES[pageKind]) return PAGES[pageKind];
  if (site) return SITES[site.replace(/^www\./, "").toLowerCase()];
  return undefined;
}
