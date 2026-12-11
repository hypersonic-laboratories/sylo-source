// Your Sylo asks the person to change their vault or their autonomy level (the client protocol, rules 819 to 824). The model proposes one change,
// with only what isn't secret (a site, a username, a card's name, a level); the server sends it to the person's full devices as a `vault_request`;
// a device shows it, the person types any secret there (a password, a card's number), passes the device's own check (Face ID, Touch ID, the
// passcode or a passkey), and the device writes it. What comes back is `vault_answer`: whether it was done, never what was typed, and never
// whether the vault already held a login for that site (rule 598).
//
// A request names the person's own sites and words, so it is their content: it travels only to their own full devices, never in a log line, an
// error report, a push notification's text or analytics. Logs hold request ids, states and codes.
import * as z from "zod";

/** The minor that added your Sylo's requests to change the vault or the level (rules 819 to 824). */
export const VAULT_REQUEST_MINOR = 83;

/**
 * The minor that added a login to add with no site named (rule 819): the sheet opens with every field empty and the person types the site there. A
 * connection below it is sent no such request.
 */
export const VAULT_SHEET_MINOR = 108;

/**
 * The minor that added a request for the person's details (rule 978): the ask `details`, which names the fields a task needs and which the card
 * shows with only those. A connection below it is sent none.
 */
export const VAULT_DETAILS_MINOR = 122;

/** How long a request waits for the person (rule 821, provisional): long enough to type a card's number, short enough not to hang a turn. */
export const VAULT_REQUEST_WAIT_MS = 5 * 60_000;

/** The most requests open at once for one person (rule 821): one at a time is what a person can answer. */
export const MAX_OPEN_VAULT_REQUESTS = 1;

/** Lab (the mode with no gates) keeps a request as a durable card: it waits a day for the person, and the work that asked carries on when it ends. */
export const VAULT_REQUEST_KEPT_MS = 24 * 60 * 60_000;

/** The most requests open at once in lab, where each is a card that waits a day and the work behind it is not held up on the one before. */
export const MAX_OPEN_VAULT_REQUESTS_KEPT = 8;

/** The most code points of a username, and of a card's name, a request carries (rule 819). */
export const VAULT_USERNAME_POINTS = 128;
export const VAULT_CARD_NAME_POINTS = 40;
/** The most code points of a social provider's name a login request carries. */
export const VAULT_PROVIDER_POINTS = 40;

/** How a request stands (rule 820): open, then done, declined, expired, or closed when the work that asked ended first. */
export const vaultRequestStates = ["open", "done", "declined", "expired", "closed"] as const;
export type VaultRequestState = (typeof vaultRequestStates)[number];

/** What the person did on their device (rule 822). */
export const vaultAnswerOutcomes = ["done", "declined", "unable"] as const;

/**
 * The details a task may ask for (rule 978), each a group the form shows together: the legal name (first, middle, last), the date of birth, the
 * gender as on an ID, the Known Traveler Number (TSA PreCheck, Global Entry), the redress number, the passport (number, country, expiry), a phone, an
 * email and the home address.
 */
export const vaultDetailsFields = ["name", "dob", "gender", "ktn", "redress", "passport", "phone", "email", "address"] as const;
export type VaultDetailsField = (typeof vaultDetailsFields)[number];

/** How a login signs in, as the Add a login screen offers it (capability `vault_login_choices`). */
export const vaultLoginMethods = ["password", "social", "email", "passkey"] as const;

const levels = ["conservative", "proactive", "transcendence"] as const;
const requestId = z.string().regex(/^[A-Za-z0-9_-]{16}$/);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const time = z.int().min(0);

/** A host name in lower case, such as `netflix.com` or `accounts.google.com`: no scheme, port, path or user. */
export const vaultSite = z
  .string()
  .min(3)
  .max(253)
  .regex(/^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/, "a host name in lower case");

/** Plain words on one line: trimmed, well formed, no control or format character and no angle bracket, so a sheet draws it as text. */
function plainText(points: number) {
  return z
    .string()
    .min(1)
    .refine((text) => [...text].length <= points, `at most ${points} code points`)
    .refine((text) => text.isWellFormed() && text === text.trim(), "trimmed, well-formed text")
    .refine((text) => !/[\p{Cc}\p{Cf}<>]/u.test(text), "plain words on one line");
}

/**
 * The change your Sylo asks for (rule 819), never a secret: a login to add or edit, by its site and maybe its username (an add may name neither, and
 * the person types both in the sheet); a card to add or edit, by the name the person gave it; or the autonomy level to set.
 */
export const vaultAskSchema = z.discriminatedUnion("what", [
  z
    .strictObject({
      what: z.literal("login"),
      // `make`: your Sylo is making an account at `site` and asks the person to confirm it is them, so the login it makes is saved to their Vault (capability `vault_make`)
      op: z.enum(["add", "edit", "make"]),
      site: vaultSite.exactOptional(),
      username: plainText(VAULT_USERNAME_POINTS).exactOptional(),
      // the choices the person already said, which the screen only preselects (capability `vault_login_choices`): none is a secret, and `fills: "own"` is
      // still written only after the device's passkey check
      method: z.enum(vaultLoginMethods).exactOptional(),
      provider: plainText(VAULT_PROVIDER_POINTS).exactOptional(),
      fills: z.enum(["ask", "own"]).exactOptional(),
    })
    .refine((ask) => ask.op === "add" || ask.site !== undefined, { message: "a login to edit or make names its site" })
    .refine((ask) => ask.op !== "make" || (ask.method === undefined && ask.provider === undefined), { message: "a login to make carries no sign-in choices" })
    .refine((ask) => ask.provider === undefined || ask.method === "social", { message: "a provider goes with a social sign-in" })
    .refine((ask) => ask.fills === undefined || ask.op === "add", { message: "the choice of who signs in is set when a login is added" }),
  z
    .strictObject({ what: z.literal("card"), op: z.enum(["add", "edit"]), name: plainText(VAULT_CARD_NAME_POINTS).exactOptional() })
    .refine((ask) => ask.op === "add" || ask.name !== undefined, { message: "a card to edit is named" }),
  z.strictObject({ what: z.literal("autonomy"), level: z.enum(levels) }),
  z
    .strictObject({ what: z.literal("details"), fields: z.array(z.enum(vaultDetailsFields)).min(1).max(vaultDetailsFields.length) })
    .refine((ask) => new Set(ask.fields).size === ask.fields.length, { message: "no field twice" }),
]);
export type VaultAsk = z.infer<typeof vaultAskSchema>;

/**
 * The minor a connection needs to be shown `ask` (rule 824): a login to add with no site needs `VAULT_SHEET_MINOR`, the person's details
 * `VAULT_DETAILS_MINOR`, every other ask the first minor.
 */
export function vaultAskMinor(ask: VaultAsk): number {
  if (ask.what === "details") {
    return VAULT_DETAILS_MINOR;
  }
  return ask.what === "login" && ask.site === undefined ? VAULT_SHEET_MINOR : VAULT_REQUEST_MINOR;
}

// A request, to every full device's connection of minor 83 or more that had its sync, whenever it opens or its state changes, and each open one
// in the sync (rule 820). `runId` and `thread` say which work asked, as a confirm card's do.
export const vaultRequestFrameSchema = z.strictObject({
  type: z.literal("vault_request"),
  requestId,
  state: z.enum(vaultRequestStates),
  ask: vaultAskSchema,
  expires: time,
  runId: id.exactOptional(),
  thread: id.exactOptional(),
});

// The person's answer from a full device (rule 822): done once the device wrote the change, declined for their no, unable when this device can't
// confirm it is them with a passkey (the request stays open for their other devices). Nothing else: no password,
// number, code, username, record id or whether the vault held anything for the site, so the frame has no member that could carry one.
export const vaultAnswerFrameSchema = z.strictObject({
  type: z.literal("vault_answer"),
  requestId,
  outcome: z.enum(vaultAnswerOutcomes),
});

export type VaultRequestFrame = z.infer<typeof vaultRequestFrameSchema>;
export type VaultAnswerFrame = z.infer<typeof vaultAnswerFrameSchema>;

/** The frames of this minor, by type, which the codec and `typeMinors` register. */
export const VAULT_REQUEST_CLIENT_TYPES = ["vault_answer"] as const;
export const VAULT_REQUEST_SERVER_TYPES = ["vault_request"] as const;
