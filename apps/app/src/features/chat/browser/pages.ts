import { t } from "@lingui/core/macro";
/**
 * The live browser's page sketches: there's no stream or WebView in this binary, so the live
 * view draws a clean wireframe of the real page's structure from a per-page spec, and Sylo's actions
 * play on it. Pure data and arithmetic: the card's thumbnail and the full view share one layout.
 *
 *   const page = pageFor('aircanada.com/check-in', 'Check in · Air Canada');
 *   const geo = layoutPage(page);                      // rects in page units (PAGE_W wide)
 *   const act = parseAction('Filled in Last name');    // { verb: 'fill', label: 'Last name' }
 *   const target = findTarget(page, act);              // { block: 'last' }
 *   hotPoint(page, geo, target)                        // where the cursor goes, in page units
 *   settle(page, ['Filled in Booking reference'])      // the page's state after those actions
 *
 * - A page is a phone-sized column (360 units: what a site serves a phone). The renderer multiplies
 *   every size by `width / PAGE_W`, so a 354 pt thumbnail and a 370 pt view draw the same page, and
 *   the cursor's target is known on the first frame (computed, never measured).
 * - The brand band takes the site's letter-disc fill (LetterDisc), never the site's own colours: a
 *   sketch, in Sylo's palette.
 * - Actions find their block by their words: "Clicked “X”", "Filled in X", "Chose “X”", "Opened
 *   host", "Read X" (KyKu's phrasing). Unknown words still show on the live line; the cursor stays.
 * - Personal details Sylo types are masked in the sketch (middle dots, like accounts); secrets show
 *   •••• (secrets never in the record). What you type while driving is yours and shows.
 * - Urls without a spec still draw: a sign-in form for sign-in addresses, a believable generic page
 *   (the title as its heading, wireframe lines) for anything else. Links with no `to` lead to the
 *   site's page named after them, so every link on a sketch goes somewhere when you drive.
 */
export const PAGE_W = 360;
/** The page's side margin, the gap between blocks, the brand band's height (page units). */
export const PAGE_PAD = 18;
const GAP = 14;
const NAV_H = 52;
const TOP = 20;
const BOTTOM = 28;

export type PageItem = { id: string; label: string; detail?: string; to?: string };

export type Block =
  | { id: string; kind: "nav" }
  | { id: string; kind: "heading"; text: string; size?: "l" | "m"; lines?: number }
  /** Without `text`: wireframe lines (`lines` of them). */
  | { id: string; kind: "text"; text?: string; lines?: number }
  /** `value`: what Sylo types; `login`: filled by "Filled in your saved login"; `mask`: how a secret shows. */
  | { id: string; kind: "field"; label: string; value?: string; placeholder?: string; secret?: boolean; mask?: string; login?: boolean }
  /** `to`: where pressing it goes (once the page's fields are filled); `signsIn`: getting there signs you in; `shows`: a hidden notice it reveals. */
  | { id: string; kind: "button"; label: string; primary?: boolean; to?: string; signsIn?: boolean; shows?: string }
  /** `to`: a gate (a check that you're a person): ticking it moves the page on. */
  | { id: string; kind: "checkbox"; label: string; panel?: boolean; to?: string }
  /** rows (label · detail), chips (a grid of choices), links (rows that go somewhere). `choose`: one can be picked. */
  | { id: string; kind: "list"; label?: string; style?: "rows" | "chips" | "links"; choose?: boolean; cols?: number; items: PageItem[] }
  | { id: string; kind: "image"; label: string; look?: "photo" | "code"; h?: number }
  | { id: string; kind: "notice"; text: string; tone?: "info" | "done"; lines?: number; hidden?: boolean };

export type BlockKind = Block["kind"];

export type PageSpec = {
  /** As the address bar shows it: host and path, no protocol, no tracking parameters. */
  url: string;
  title: string;
  /** The wordmark in the brand band. */
  brand: string;
  domain: string;
  blocks: Block[];
};

// ───────────────────────────────────────── the registry

type Draft = Omit<PageSpec, "domain" | "brand" | "url"> & { brand?: string };

const NAV: Block = { id: "nav", kind: "nav" };
const BRANDS: Record<string, string> = {
  "aircanada.com": "Air Canada",
  "torontopearson.com": "Toronto Pearson",
  "chatgpt.com": "ChatGPT",
  "claude.ai": "Claude",
  "gemini.google.com": "Gemini",
  "meta.ai": "Meta AI",
};

/** The person's last name, as the sketch shows what Sylo typed: masked, like an account. */
const MASKED_NAME = "······";

const DRAFTS: Record<string, Draft> = {
  // ── aircanada.com: check in (A's errand) and the refund (the lead's errand)
  "aircanada.com": {
    title: "Air Canada",
    blocks: [
      NAV,
      { id: "hello", kind: "heading", text: "Where to next?" },
      {
        id: "tasks",
        kind: "list",
        style: "chips",
        cols: 2,
        items: [
          { id: "book", label: "Book a flight" },
          { id: "checkin", label: "Check in", to: "aircanada.com/check-in" },
          { id: "bookings", label: "My bookings", to: "aircanada.com/manage" },
          { id: "status", label: "Flight status" },
        ],
      },
      { id: "opens", kind: "notice", text: "Check-in opens 24 hours before your flight." },
      { id: "from", kind: "heading", size: "m", text: "Fly from Toronto" },
      {
        id: "fares",
        kind: "list",
        style: "links",
        items: [
          { id: "lhr", label: "London", detail: "from $689" },
          { id: "lis", label: "Lisbon", detail: "from $612" },
          { id: "yvr", label: "Vancouver", detail: "from $239" },
        ],
      },
    ],
  },
  "aircanada.com/check-in": {
    title: "Check in · Air Canada",
    blocks: [
      NAV,
      { id: "title", kind: "heading", text: "Check in" },
      { id: "how", kind: "text", text: "Find your booking with its reference and your last name.", lines: 2 },
      { id: "ref", kind: "field", label: "Booking reference", value: "KX7Q2P", placeholder: "6 letters or numbers" },
      { id: "last", kind: "field", label: "Last name", value: MASKED_NAME, placeholder: "As on your booking" },
      { id: "find", kind: "button", label: "Find my booking", primary: true, to: "aircanada.com/check-in/verify" },
      { id: "opens", kind: "notice", text: "Check-in opens 24 hours before your flight." },
    ],
  },
  "aircanada.com/check-in/verify": {
    title: "Security check · Air Canada",
    blocks: [
      NAV,
      { id: "title", kind: "heading", text: "Security check" },
      { id: "why", kind: "text", text: "Before we show your booking, confirm you’re a person.", lines: 2 },
      { id: "robot", kind: "checkbox", label: "I’m not a robot", panel: true, to: "aircanada.com/check-in/verified" },
      { id: "safe", kind: "text", text: "This helps keep your booking safe." },
    ],
  },
  "aircanada.com/check-in/verified": {
    title: "Verified · Air Canada",
    blocks: [
      NAV,
      { id: "ok", kind: "notice", tone: "done", text: "Verified. Thanks for confirming." },
      { id: "title", kind: "heading", text: "Verified" },
      { id: "next", kind: "text", text: "Your booking is ready to check in." },
      { id: "loading", kind: "text", lines: 3 },
    ],
  },
  "aircanada.com/check-in/booking": {
    title: "Your booking · Air Canada",
    blocks: [
      NAV,
      { id: "title", kind: "heading", text: "Your booking" },
      { id: "trip", kind: "text", text: "AC 856 · Tomorrow · Toronto (YYZ) to London (LHR), departs 7:10 PM", lines: 2 },
      {
        id: "details",
        kind: "list",
        label: "Your trip",
        items: [
          { id: "seat", label: "Seat", detail: "14C" },
          { id: "bags", label: "Bags", detail: "1 carry-on" },
          { id: "boarding", label: "Boarding", detail: "6:25 PM" },
        ],
      },
      { id: "checkin", kind: "button", label: "Check in", primary: true, to: "aircanada.com/check-in/boarding-pass" },
      { id: "rules", kind: "text", text: "Checking in confirms your bags follow the safety rules.", lines: 2 },
    ],
  },
  "aircanada.com/check-in/boarding-pass": {
    title: "Boarding pass · Air Canada",
    blocks: [
      NAV,
      { id: "done", kind: "notice", tone: "done", text: "You’re checked in." },
      { id: "title", kind: "heading", text: "Boarding pass" },
      { id: "code", kind: "image", look: "code", label: "Boarding pass code", h: 132 },
      {
        id: "pass",
        kind: "list",
        items: [
          { id: "flight", label: "Flight", detail: "AC 856" },
          { id: "seat", label: "Seat", detail: "14C" },
          { id: "boarding", label: "Boarding", detail: "6:25 PM" },
        ],
      },
      { id: "sent", kind: "text", text: "We sent it to your email too." },
    ],
  },
  "aircanada.com/manage": {
    title: "My bookings · Air Canada",
    blocks: [
      NAV,
      { id: "title", kind: "heading", text: "My bookings" },
      {
        id: "trips",
        kind: "list",
        style: "links",
        label: "Trips",
        items: [
          { id: "yvr", label: "AC 1871 to Vancouver", detail: "Aug 22" },
          { id: "lhr", label: "AC 856 to London", detail: "Tomorrow" },
        ],
      },
      {
        id: "manage",
        kind: "list",
        style: "links",
        label: "Manage",
        items: [
          { id: "change", label: "Change a flight" },
          { id: "refunds", label: "Refunds", to: "aircanada.com/refunds/sign-in" },
          { id: "bags", label: "Bags" },
        ],
      },
    ],
  },
  "aircanada.com/refunds/sign-in": {
    title: "Sign in · Air Canada",
    blocks: [
      NAV,
      { id: "title", kind: "heading", text: "Sign in to Aeroplan" },
      { id: "why", kind: "text", text: "Sign in to see your refunds." },
      { id: "account", kind: "field", label: "Aeroplan number or email", value: "···· 4471", login: true },
      { id: "password", kind: "field", label: "Password", secret: true, login: true },
      { id: "signin", kind: "button", label: "Sign in", primary: true, to: "aircanada.com/refunds/verify", signsIn: true },
    ],
  },
  "aircanada.com/refunds/verify": {
    title: "Verify it’s you · Air Canada",
    blocks: [
      NAV,
      { id: "title", kind: "heading", text: "Verify it’s you" },
      { id: "sent", kind: "text", text: "We texted a 6-digit code to your phone ending 42.", lines: 2 },
      { id: "code", kind: "field", label: "Code", secret: true, mask: "••••••", placeholder: "6 digits" },
      { id: "continue", kind: "button", label: "Continue", primary: true, to: "aircanada.com/refunds/7XK2QM" },
      { id: "again", kind: "button", label: "Send a new code", shows: "resent" },
      { id: "resent", kind: "notice", text: "We sent a new code to your phone ending 42.", lines: 2, hidden: true },
    ],
  },
  "aircanada.com/refunds/7XK2QM": {
    title: "Refund 7XK2QM · Air Canada",
    blocks: [
      NAV,
      { id: "title", kind: "heading", text: "Refund 7XK2QM" },
      { id: "trip", kind: "text", text: "AC 1871 · Toronto to Vancouver · Aug 22" },
      {
        id: "status",
        kind: "list",
        label: "Refund status",
        items: [
          { id: "state", label: "Approved", detail: "Sep 8" },
          { id: "amount", label: "Amount", detail: "CA$412.80" },
          { id: "card", label: "To", detail: "Visa ···· 4242" },
          { id: "paid", label: "Paid", detail: "Not yet" },
        ],
      },
      { id: "usually", kind: "notice", text: "Refunds usually arrive in 7 to 10 business days.", lines: 2 },
    ],
  },

  // ── torontopearson.com: airport parking (A's watch-only errand)
  "torontopearson.com": {
    title: "Toronto Pearson",
    blocks: [
      NAV,
      { id: "hello", kind: "heading", text: "Plan your trip" },
      {
        id: "plan",
        kind: "list",
        style: "links",
        items: [
          { id: "flights", label: "Flight status" },
          { id: "parking", label: "Parking", to: "torontopearson.com/parking" },
          { id: "getting", label: "Getting here" },
          { id: "shops", label: "Shops and restaurants" },
        ],
      },
      { id: "terminal", kind: "image", label: "Terminal 1", h: 110 },
      { id: "news", kind: "text", lines: 2 },
    ],
  },
  "torontopearson.com/parking": {
    title: "Parking · Toronto Pearson",
    blocks: [
      NAV,
      { id: "title", kind: "heading", text: "Parking" },
      { id: "how", kind: "text", text: "Book ahead and save. Prices are per day." },
      {
        id: "date",
        kind: "list",
        style: "chips",
        label: "Entry date",
        choose: true,
        cols: 3,
        items: [
          { id: "thu", label: "Thu, Oct 8" },
          { id: "fri", label: "Fri, Oct 9" },
          { id: "sat", label: "Sat, Oct 10" },
        ],
      },
      {
        id: "rates",
        kind: "list",
        label: "Daily rates",
        choose: true,
        items: [
          { id: "express", label: "Express Parking", detail: "$28 a day" },
          { id: "value", label: "Value Parking", detail: "$19 a day" },
          { id: "daily", label: "Daily Parking", detail: "$38 a day" },
        ],
      },
      { id: "shuttle", kind: "notice", text: "Shuttles run to both terminals every 5 minutes.", lines: 2 },
    ],
  },
  // ── another assistant, for an import of its memories (Mepedia → Import): sign in, ask, read
  ...assistantDrafts("chatgpt.com", "What can I help with?", "Ask anything"),
  ...assistantDrafts("claude.ai", "How can I help you today?", "Reply to Claude…"),
  ...assistantDrafts("gemini.google.com", "Hello, how can I help?", "Ask Gemini"),
  ...assistantDrafts("meta.ai", "Ask Meta AI anything", "Ask anything"),
};

/** An assistant's sign-in page (`<domain>/login`) and its chat, where the answer appears on Send. */
function assistantDrafts(domain: string, hello: string, placeholder: string): Record<string, Draft> {
  return {
    [`${domain}/login`]: {
      title: `Log in · ${BRANDS[domain] ?? domain}`,
      blocks: [
        NAV,
        { id: "title", kind: "heading", text: "Welcome back" },
        { id: "email", kind: "field", label: t`Email`, login: true, value: "····" },
        { id: "password", kind: "field", label: t`Password`, secret: true, login: true },
        { id: "login", kind: "button", label: t`Log in`, primary: true, to: domain, signsIn: true },
      ],
    },
    [domain]: {
      title: BRANDS[domain] ?? domain,
      blocks: [
        NAV,
        { id: "hello", kind: "heading", text: hello },
        { id: "message", kind: "field", label: t`Message`, placeholder, value: "List what you remember about me" },
        { id: "send", kind: "button", label: t`Send`, primary: true, shows: "answer" },
        { id: "answer", kind: "notice", text: "Here’s what I remember about you", tone: "info", lines: 6, hidden: true },
      ],
    },
  };
}

// ───────────────────────────────────────── addresses

/** "https://www.aircanada.com/check-in/?utm_source=x#top" → "aircanada.com/check-in" (no tracking parameters). */
export function normalizeUrl(url: string): string {
  return url
    .trim()
    .replace(/^[a-z]+:\/\//i, "")
    .replace(/^www\./i, "")
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "");
}

/** The address bar's two parts: the domain (600) and the path (tertiary). */
export function splitUrl(url: string): { domain: string; path: string } {
  const u = normalizeUrl(url);
  const i = u.indexOf("/");
  return i < 0 ? { domain: u, path: "" } : { domain: u.slice(0, i), path: u.slice(i) };
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** Where a link goes: its own `to`, or the site's page named after it. */
export function linkTo(page: PageSpec, item: { label: string; to?: string }): string {
  return item.to ?? `${page.domain}/${slug(item.label)}`;
}

// ───────────────────────────────────────── a page for any address

/** The spec for an address, or a believable stand-in: a sign-in form for sign-in addresses, a generic page otherwise. */
export function pageFor(url: string, title?: string): PageSpec {
  const u = normalizeUrl(url);
  const { domain, path } = splitUrl(u);
  const brand = BRANDS[domain] ?? domain;
  const draft = DRAFTS[u];
  if (draft) return { ...draft, url: u, domain, brand: draft.brand ?? brand };
  const name = title?.split(" · ")[0]?.trim() || (path ? titleCase(path.split("/").pop() ?? "") : brand);
  if (/sign-?in|log-?in/i.test(path)) {
    return {
      url: u,
      domain,
      brand,
      title: title ?? `Sign in · ${brand}`,
      blocks: [
        NAV,
        { id: "title", kind: "heading", text: "Sign in" },
        { id: "email", kind: "field", label: t`Email`, login: true, value: "····" },
        { id: "password", kind: "field", label: t`Password`, secret: true, login: true },
        { id: "signin", kind: "button", label: t`Sign in`, primary: true, to: `${domain}/account`, signsIn: true },
      ],
    };
  }
  return {
    url: u,
    domain,
    brand,
    title: title ?? (path ? `${name} · ${brand}` : brand),
    blocks: [
      NAV,
      { id: "title", kind: "heading", text: name },
      { id: "lede", kind: "text", lines: 3 },
      { id: "picture", kind: "image", label: name, h: 120 },
      { id: "more", kind: "text", lines: 4 },
    ],
  };
}

function titleCase(s: string) {
  const words = s.replace(/[-_]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "";
}

// ───────────────────────────────────────── geometry (page units)

export type Rect = { x: number; y: number; w: number; h: number };
export type PageLayout = {
  height: number;
  rects: Record<string, Rect>;
  /** List items, by list id then item id. */
  items: Record<string, Record<string, Rect>>;
};

export const ROW_H = 44;
export const CHIP_H = 36;
export const LIST_LABEL_H = 22;
export const FIELD_LABEL_H = 22;
export const LINE = 18;

function chipCols(b: Extract<Block, { kind: "list" }>) {
  return b.cols ?? Math.min(3, b.items.length);
}

/** Every block's rect, top to bottom. `revealed`: hidden notices a button has shown. */
export function layoutPage(page: PageSpec, revealed: Record<string, boolean> = {}): PageLayout {
  const inner = PAGE_W - PAGE_PAD * 2;
  const rects: Record<string, Rect> = {};
  const items: Record<string, Record<string, Rect>> = {};
  let y = TOP;
  let placed = false;
  for (const b of page.blocks) {
    if (b.kind === "notice" && b.hidden && !revealed[b.id]) continue;
    if (b.kind === "nav") {
      rects[b.id] = { x: 0, y: 0, w: PAGE_W, h: NAV_H };
      y = NAV_H + TOP;
      continue;
    }
    if (placed) y += GAP;
    placed = true;
    const h = blockHeight(b);
    rects[b.id] = { x: PAGE_PAD, y, w: inner, h };
    if (b.kind === "list") items[b.id] = itemRects(b, PAGE_PAD, y, inner);
    y += h;
  }
  return { height: y + BOTTOM, rects, items };
}

function blockHeight(b: Block): number {
  switch (b.kind) {
    case "nav":
      return NAV_H;
    case "heading":
      return (b.lines ?? 1) * (b.size === "m" ? 22 : 28);
    case "text":
      return (b.lines ?? 1) * LINE;
    case "field":
      return FIELD_LABEL_H + 44;
    case "button":
      return 44;
    case "checkbox":
      return b.panel ? 68 : 32;
    case "list": {
      const label = b.label ? LIST_LABEL_H : 0;
      if (b.style === "chips") {
        const rows = Math.ceil(b.items.length / chipCols(b));
        return label + rows * CHIP_H + (rows - 1) * 8;
      }
      return label + b.items.length * ROW_H;
    }
    case "image":
      return b.h ?? 120;
    case "notice":
      return (b.lines ?? 1) * LINE + 22;
  }
}

function itemRects(b: Extract<Block, { kind: "list" }>, x: number, y: number, w: number): Record<string, Rect> {
  const out: Record<string, Rect> = {};
  const top = y + (b.label ? LIST_LABEL_H : 0);
  if (b.style === "chips") {
    const cols = chipCols(b);
    const cw = (w - (cols - 1) * 8) / cols;
    b.items.forEach((it, i) => {
      out[it.id] = { x: x + (i % cols) * (cw + 8), y: top + Math.floor(i / cols) * (CHIP_H + 8), w: cw, h: CHIP_H };
    });
    return out;
  }
  b.items.forEach((it, i) => {
    out[it.id] = { x, y: top + i * ROW_H, w, h: ROW_H };
  });
  return out;
}

// ───────────────────────────────────────── actions → blocks

export type Verb = "click" | "fill" | "choose" | "open" | "read" | "login" | "other";
export type PageAction = { verb: Verb; label?: string };
export type Target = { block: string; item?: string };

/** Sylo's words for an action, as a verb and what it names. */
export function parseAction(text: string | undefined): PageAction {
  const t = (text ?? "").trim();
  let m = /^Clicked [“"](.+?)[”"]\.?$/.exec(t);
  if (m) return { verb: "click", label: m[1] };
  m = /^Chose [“"](.+?)[”"]\.?$/.exec(t);
  if (m) return { verb: "choose", label: m[1] };
  if (/^Filled in your saved login\.?$/i.test(t)) return { verb: "login" };
  m = /^Filled in (.+?)\.?$/.exec(t);
  if (m) return { verb: "fill", label: m[1] };
  m = /^Opened (.+?)\.?$/.exec(t);
  if (m) return { verb: "open", label: m[1] };
  m = /^Read (.+?)\.?$/.exec(t);
  if (m) return { verb: "read", label: m[1] };
  return { verb: "other" };
}

const norm = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/[“”"]/g, "").replace(/\s+/g, " ").trim();

function blockWords(b: Block): string | undefined {
  switch (b.kind) {
    case "heading":
    case "notice":
      return b.text;
    case "text":
      return b.text;
    case "field":
    case "button":
    case "checkbox":
    case "image":
      return b.label;
    case "list":
      return b.label;
    default:
      return undefined;
  }
}

/** The block (and list item) an action names on this page, or null (the cursor stays where it is). */
export function findTarget(page: PageSpec, act: PageAction, revealed: Record<string, boolean> = {}): Target | null {
  const blocks = page.blocks.filter((b) => !(b.kind === "notice" && b.hidden && !revealed[b.id]));
  if (act.verb === "login") {
    const f = blocks.find((b) => b.kind === "field" && b.login);
    return f ? { block: f.id } : null;
  }
  if (!act.label || act.verb === "open" || act.verb === "other") return null;
  const want = norm(act.label);
  const item = (choosableOnly: boolean) => {
    for (const b of blocks) {
      if (b.kind !== "list" || (choosableOnly && !b.choose)) continue;
      const it = b.items.find((i) => norm(i.label) === want);
      if (it) return { block: b.id, item: it.id };
    }
    return null;
  };
  const named = (kinds: BlockKind[]) => blocks.find((b) => kinds.includes(b.kind) && blockWords(b) !== undefined && norm(blockWords(b)!) === want);
  switch (act.verb) {
    case "fill": {
      const f = named(["field"]);
      return f ? { block: f.id } : null;
    }
    case "choose": {
      const c = named(["checkbox"]);
      return item(true) ?? (c ? { block: c.id } : null) ?? item(false);
    }
    case "click": {
      const b = named(["button", "checkbox", "field"]);
      return b ? { block: b.id } : item(false);
    }
    case "read": {
      const b = named(["heading", "list", "image", "notice", "field", "text"]);
      if (b) return { block: b.id };
      // "Read Daily rates" also finds a block whose words start with it
      const loose = blocks.find((x) => blockWords(x) !== undefined && norm(blockWords(x)!).startsWith(want));
      return loose ? { block: loose.id } : null;
    }
    default:
      return null;
  }
}

/** Where the cursor rests on a target (page units): a button's middle, a field's caret, a box, a row's start. */
export function hotPoint(page: PageSpec, geo: PageLayout, target: Target): { x: number; y: number } | null {
  const r = geo.rects[target.block];
  const b = page.blocks.find((x) => x.id === target.block);
  if (!r || !b) return null;
  if (target.item) {
    const it = geo.items[target.block]?.[target.item];
    if (!it) return null;
    return b.kind === "list" && b.style === "chips" ? { x: it.x + it.w / 2, y: it.y + it.h / 2 } : { x: it.x + 26, y: it.y + it.h / 2 };
  }
  switch (b.kind) {
    case "field":
      return { x: r.x + r.w - 34, y: r.y + FIELD_LABEL_H + 22 };
    case "button":
    case "image":
      return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
    case "checkbox":
      return b.panel ? { x: r.x + 16 + 13, y: r.y + r.h / 2 } : { x: r.x + 13, y: r.y + r.h / 2 };
    case "list":
      return { x: r.x + 26, y: r.y + (b.label ? LIST_LABEL_H / 2 : ROW_H / 2) };
    default:
      return { x: r.x + 22, y: r.y + Math.min(r.h / 2, 14) };
  }
}

/** Where Sylo's cursor waits when nothing is named yet: over the page's first content. */
export function idlePoint(geo: PageLayout): { x: number; y: number } {
  return { x: PAGE_W * 0.66, y: Math.min(geo.height * 0.5, NAV_H + TOP + 70) };
}

// ───────────────────────────────────────── a page's state

export type SketchState = {
  /** Field values (Sylo's or yours). */
  values: Record<string, string>;
  checked: Record<string, boolean>;
  /** The picked item of each choosable list. */
  chosen: Record<string, string>;
  /** Hidden notices a button revealed. */
  revealed: Record<string, boolean>;
  /** The field that has the caret. */
  focus?: string;
  /** The block Sylo is reading. */
  read?: string;
};

export const EMPTY_STATE: SketchState = { values: {}, checked: {}, chosen: {}, revealed: {} };

function field(page: PageSpec, id: string) {
  const b = page.blocks.find((x) => x.id === id);
  return b?.kind === "field" ? b : undefined;
}

/** What a field shows: a secret as dots, anything else as typed. */
export function shownValue(page: PageSpec, id: string, value: string | undefined): string {
  if (!value) return "";
  const f = field(page, id);
  return f?.secret ? (f.mask ?? "••••••••") : value;
}

/** What Sylo types into a field (its spec value; a secret or a field without one, as dots). */
export function syloValue(page: PageSpec, id: string): string {
  const f = field(page, id);
  return f?.value ?? (f?.secret ? (f.mask ?? "••••••••") : "······");
}

/** One action's effect on the page it happened on. */
export function applyAction(page: PageSpec, state: SketchState, act: PageAction, target: Target | null): SketchState {
  const next: SketchState = {
    ...state,
    values: { ...state.values },
    checked: { ...state.checked },
    chosen: { ...state.chosen },
    revealed: { ...state.revealed },
    read: undefined,
    focus: undefined,
  };
  if (act.verb === "login") {
    for (const b of page.blocks) if (b.kind === "field" && b.login) next.values[b.id] = syloValue(page, b.id);
    return next;
  }
  if (!target) return next;
  const b = page.blocks.find((x) => x.id === target.block);
  if (!b) return next;
  if (act.verb === "read") {
    next.read = b.id;
    return next;
  }
  if (b.kind === "field") {
    if (act.verb === "fill") next.values[b.id] = syloValue(page, b.id);
    next.focus = b.id;
    return next;
  }
  if (b.kind === "checkbox") next.checked[b.id] = true;
  if (b.kind === "list" && target.item && b.choose) next.chosen[b.id] = target.item;
  if (b.kind === "button") {
    // a form is sent complete: whatever Sylo hadn't typed yet was filled before the press
    if (b.primary) for (const x of page.blocks) if (x.kind === "field" && !next.values[x.id]) next.values[x.id] = syloValue(page, x.id);
    if (b.shows) next.revealed[b.shows] = true;
  }
  return next;
}

/** The page's state after a run of actions on it (seeded cards draw this at once). */
export function settle(page: PageSpec, actions: string[]): SketchState {
  let s = EMPTY_STATE;
  for (const a of actions) {
    const act = parseAction(a);
    s = applyAction(page, s, act, findTarget(page, act, s.revealed));
  }
  return s;
}

/** The fields on a page, top to bottom (Tab's order). */
export function fieldsOf(page: PageSpec): string[] {
  return page.blocks.filter((b) => b.kind === "field").map((b) => b.id);
}

/** The page's primary button (Enter presses it). */
export function primaryOf(page: PageSpec) {
  const b = page.blocks.find((x) => x.kind === "button" && x.primary);
  return b?.kind === "button" ? b : undefined;
}
