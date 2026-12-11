/**
 * The Vault's one sample set (the brief: "the sign-in card's saved account and the card picker's
 * cards come from the same data"). The Vault page reads it through the store; the chat's sign-in
 * card (torontohydro.com) and card picker (the passport errand) read `HYDRO_ACCOUNT` and
 * `VAULT_CARDS` from here once mock/cards/requests.ts points at this file.
 * Until then requests.ts repeats these values exactly.
 *
 * Tied to the same story as Things and Chat: the Air Canada refund filed on Sep 24, the contact lenses
 * ordered on Aug 14 from clearly.ca, the kitchen tap booked on homestars.com, Maya's passport renewal
 * paid in September, Toronto Hydro's bill behind its sign-in. Accounts show masked (nobody here is a
 * real person); a card shows its brand and last four.
 */
import { dayAt } from "@/features/things/time";

import type { VaultCard, VaultCardEntry, VaultLogin } from "./types";

/** Your Vault's cards, as anyone but you sees them (brand and last four, never the number). */
export const VAULT_CARDS: VaultCard[] = [
  { id: "visa-4242", brand: "Visa", last4: "4242", expires: "08/28", nickname: "Travel" },
  { id: "mc-5100", brand: "Mastercard", last4: "5100", expires: "11/27", nickname: "Everyday" },
  { id: "amex-1005", brand: "Amex", last4: "1005", expires: "03/29", nickname: "Household" },
];

/** The login the Toronto Hydro errand signs in with (the chat's sign-in card shows it). */
export const HYDRO_ACCOUNT = "y···@outlook.com";

// the story's fixed dates (2026), as in Things and Mepedia
const fixed = (month: number, day: number, hour = 9, minute = 0) => new Date(2026, month - 1, day, hour, minute).getTime();

/** The sample logins and cards, timed against `now` where the story is relative (the tap, six days ago). */
export function sampleVault(now: number): { logins: VaultLogin[]; cards: VaultCardEntry[] } {
  const logins: VaultLogin[] = [
    {
      id: "hydro",
      kind: "login",
      site: { domain: "torontohydro.com" },
      account: HYDRO_ACCOUNT,
      savedAt: fixed(3, 2, 19, 40),
      lastUsed: { at: fixed(9, 3, 8, 14), errand: "Toronto Hydro bill" },
    },
    {
      id: "aircanada",
      kind: "login",
      site: { domain: "aircanada.com" },
      account: "y···@outlook.com",
      savedAt: fixed(1, 20, 12, 5),
      lastUsed: { at: fixed(9, 24, 14, 10), errand: "Air Canada refund" },
    },
    {
      id: "clearly",
      kind: "login",
      site: { domain: "clearly.ca" },
      account: "y···@outlook.com",
      savedAt: fixed(5, 14, 20, 2),
      lastUsed: { at: fixed(8, 14, 20, 4), errand: "Contact lenses" },
    },
    {
      id: "homestars",
      kind: "login",
      site: { domain: "homestars.com" },
      account: "y···@outlook.com",
      savedAt: fixed(6, 2, 18, 30),
      lastUsed: { at: dayAt(now, -6, 9, 1), errand: "Kitchen tap fixed" },
    },
    // saved by you, not used by an errand yet
    { id: "dropbox", kind: "login", site: { domain: "dropbox.com" }, account: "y···@arbourstudio.com", savedAt: fixed(9, 12, 10, 15) },
    // another assistant's login: Sylo can go and fetch its memories (Mepedia → Import)
    { id: "chatgpt", kind: "login", site: { domain: "chatgpt.com" }, account: "y···@gmail.com", savedAt: fixed(9, 30, 8, 40) },
  ];
  const used: Record<string, VaultCardEntry["lastUsed"]> = {
    "visa-4242": { at: fixed(9, 16, 19, 2), errand: "Maya’s passport renewal" },
    "mc-5100": { at: fixed(8, 14, 20, 6), errand: "Contact lenses" },
  };
  const cards: VaultCardEntry[] = VAULT_CARDS.map((c, i) => ({ ...c, kind: "card", savedAt: fixed(2 + i, 10, 9, 0), lastUsed: used[c.id] }));
  return { logins, cards };
}

/** How many logins the dev `many` seed holds and how many arrive together (the real read delivers a Vault's logins in chunks of a hundred). */
export const MANY_LOGINS = 1601;
export const MANY_CHUNK = 100;
/** The pause between chunks (the real read’s pace). */
export const MANY_CHUNK_MS = 250;

/**
 * Dev: a large Vault's logins, newest first (site0001.example.com ... site1601.example.com), cut in the chunks the real read delivers them in, OLDEST chunk
 * first: each later chunk is newer and goes on top of what is there, so the rows already measured move down (the case that broke the list). Labels only.
 */
export function manyLoginChunks(now: number): VaultLogin[][] {
  const all: VaultLogin[] = Array.from({ length: MANY_LOGINS }, (_, i) => {
    const domain = `site${String(i + 1).padStart(4, "0")}.example.com`;
    const account = i % 11 === 0 ? "a.very.long.account.name.for.this.site···@outlook.com" : "y···@outlook.com";
    return {
      id: `many-${i + 1}`,
      kind: "login",
      site: { domain },
      account,
      savedAt: now - (i + 1) * 3_600_000,
      ...(i % 7 === 0 ? { lastUsed: { at: now - (i + 1) * 1_800_000, errand: "Weekly order" } } : {}),
      ...(i % 13 === 0 ? { method: "social" as const, provider: "Google" } : {}),
      find: `${domain} ${account}`.toLowerCase(),
    };
  });
  const chunks: VaultLogin[][] = [];
  for (let end = all.length; end > 0; end -= MANY_CHUNK) chunks.push(all.slice(Math.max(0, end - MANY_CHUNK), end));
  return chunks;
}
