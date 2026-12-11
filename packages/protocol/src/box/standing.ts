// Where a page stands with its site, as the box tells it in the action line (the browser-box spec, rule 32, change `page-standing-told`): the HTTP status
// its main document came with, and a check for people or a vendor's refusal the box found by the page's structure (a vendor's own frame, element or
// script), never by its words. The sentences are the box's own and fixed; `readStanding` reads them back, and they carry no word of the site's.

/**
 * The checks for people the box knows by their structure: Cloudflare's interstitial page (`cloudflare`) and its Turnstile widget, reCAPTCHA, hCaptcha,
 * HUMAN's press and hold (`human`), DataDome, Arkose, Akamai's challenge page, and a site's own picture CAPTCHA (`captcha`, Amazon's among them).
 */
export const CHECK_KINDS = ["cloudflare", "turnstile", "recaptcha", "hcaptcha", "human", "datadome", "arkose", "akamai", "captcha"] as const;
export type CheckKind = (typeof CHECK_KINDS)[number];

/** The vendors whose own frame says the browser was refused outright, which no tick or wait clears: DataDome's block frame, Imperva's block page. */
export const REFUSAL_KINDS = ["datadome", "imperva"] as const;
export type RefusalKind = (typeof REFUSAL_KINDS)[number];

/** What the box found of the page's standing: the main document's status (100 to 599), a check that still asks, and a vendor's refusal. */
export interface PageStanding {
  readonly status?: number;
  readonly check?: CheckKind;
  readonly refused?: RefusalKind;
}

/** The ops whose result tells the status whatever it is: they load a document. Any other result tells it only when it is 400 or more. */
export const NAVIGATING_OPS: ReadonlySet<string> = new Set(["open", "back", "forward", "reload", "tabs_new"]);

export function statusSentence(status: number): string {
  return `The site answered HTTP ${status}.`;
}

export function checkSentence(check: CheckKind): string {
  return `The page shows a check for people (${check}).`;
}

export function refusalSentence(refused: RefusalKind): string {
  return `The site's bot protection (${refused}) refused this browser.`;
}

/** Whether `status` is a status a document can come with. */
export function isStatus(status: unknown): status is number {
  return typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599;
}

/** The sentences a result of `op` says of the page's standing, in the order the box writes them. */
export function standingSentences(standing: PageStanding, op: string | undefined): string[] {
  const { status, check, refused } = standing;
  const told = status !== undefined && isStatus(status) && (status >= 400 || (op !== undefined && NAVIGATING_OPS.has(op)));
  return [
    ...(told ? [statusSentence(status)] : []),
    ...(check === undefined ? [] : [checkSentence(check)]),
    ...(refused === undefined ? [] : [refusalSentence(refused)]),
  ];
}

// The box's own sentences, each whole. The site's words in an action line (a dialog's) are JSON strings, taken out before these are looked for.
const STATUS_SENTENCE = /(?:^| )The site answered HTTP ([1-5][0-9]{2})\.(?= |$)/u;
const CHECK_SENTENCE = /(?:^| )The page shows a check for people \(([a-z]+)\)\.(?= |$)/u;
const REFUSAL_SENTENCE = /(?:^| )The site's bot protection \(([a-z]+)\) refused this browser\.(?= |$)/u;
const JSON_STRING = /"(?:[^"\\]|\\.)*"/gu;

/** The standing an action line tells, read from the box's own sentences alone; empty when it tells none. */
export function readStanding(action: string | undefined): PageStanding {
  if (action === undefined) {
    return {};
  }
  const own = action.replace(JSON_STRING, '""');
  const status = matchOf(STATUS_SENTENCE, own)?.[1];
  const check = matchOf(CHECK_SENTENCE, own)?.[1];
  const refused = matchOf(REFUSAL_SENTENCE, own)?.[1];
  return {
    ...(status === undefined ? {} : { status: Number(status) }),
    ...(isCheck(check) ? { check } : {}),
    ...(isRefusal(refused) ? { refused } : {}),
  };
}

// A typed null: most action lines tell none of these.
function matchOf(pattern: RegExp, text: string): RegExpExecArray | null {
  return pattern.exec(text);
}

function isCheck(word: string | undefined): word is CheckKind {
  return (CHECK_KINDS as readonly string[]).includes(word ?? "");
}

function isRefusal(word: string | undefined): word is RefusalKind {
  return (REFUSAL_KINDS as readonly string[]).includes(word ?? "");
}
