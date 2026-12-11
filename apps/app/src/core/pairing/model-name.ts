// Pure, no imports: node tests load it by relative path.
/**
 * The friendly words for what a device says it is: a model people know ("Galaxy Z Fold8 Ultra") instead of the code its maker gave the platform
 * ("SM-F976U1"), and a system name that is a name. Used where a device writes its label (label.ts) and where a label written earlier is read
 * (src/core/devices), so a device added before this existed reads the same as one added after.
 */

/**
 * Samsung's model codes by their first seven characters (the rest is the market and the carrier). The common phones of the last five years: a
 * code that is not here says its maker ("Samsung SM-A123B"), never a guess.
 */
const SAMSUNG: Readonly<Record<string, string>> = Object.freeze({
  "SM-F900": "Galaxy Fold",
  "SM-F907": "Galaxy Fold 5G",
  "SM-F916": "Galaxy Z Fold2",
  "SM-F926": "Galaxy Z Fold3",
  "SM-F936": "Galaxy Z Fold4",
  "SM-F946": "Galaxy Z Fold5",
  "SM-F956": "Galaxy Z Fold6",
  "SM-F966": "Galaxy Z Fold7",
  "SM-F971": "Galaxy Z Fold8",
  "SM-F976": "Galaxy Z Fold8 Ultra",
  "SM-F700": "Galaxy Z Flip",
  "SM-F707": "Galaxy Z Flip 5G",
  "SM-F711": "Galaxy Z Flip3",
  "SM-F721": "Galaxy Z Flip4",
  "SM-F731": "Galaxy Z Flip5",
  "SM-F741": "Galaxy Z Flip6",
  "SM-F766": "Galaxy Z Flip7",
  "SM-G980": "Galaxy S20",
  "SM-G981": "Galaxy S20 5G",
  "SM-G985": "Galaxy S20+",
  "SM-G986": "Galaxy S20+ 5G",
  "SM-G988": "Galaxy S20 Ultra",
  "SM-G990": "Galaxy S21 FE",
  "SM-G991": "Galaxy S21",
  "SM-G996": "Galaxy S21+",
  "SM-G998": "Galaxy S21 Ultra",
  "SM-S901": "Galaxy S22",
  "SM-S906": "Galaxy S22+",
  "SM-S908": "Galaxy S22 Ultra",
  "SM-S711": "Galaxy S23 FE",
  "SM-S911": "Galaxy S23",
  "SM-S916": "Galaxy S23+",
  "SM-S918": "Galaxy S23 Ultra",
  "SM-S721": "Galaxy S24 FE",
  "SM-S921": "Galaxy S24",
  "SM-S926": "Galaxy S24+",
  "SM-S928": "Galaxy S24 Ultra",
  "SM-S731": "Galaxy S25 FE",
  "SM-S931": "Galaxy S25",
  "SM-S936": "Galaxy S25+",
  "SM-S938": "Galaxy S25 Ultra",
  "SM-A156": "Galaxy A15 5G",
  "SM-A166": "Galaxy A16 5G",
  "SM-A256": "Galaxy A25 5G",
  "SM-A346": "Galaxy A34 5G",
  "SM-A356": "Galaxy A35 5G",
  "SM-A366": "Galaxy A36 5G",
  "SM-A546": "Galaxy A54 5G",
  "SM-A556": "Galaxy A55 5G",
  "SM-A566": "Galaxy A56 5G",
});

/** A Samsung model code: `SM-` and a letter, three digits and the market's letters or digits. */
const SAMSUNG_CODE = /^SM-[A-Z]\d{3}[A-Z0-9]*$/;

/** A maker's own code for a phone ("XT2301-5", "CPH2451", "2201123G"): capitals and digits, at least one digit, no words. */
const MAKER_CODE = /^(?=.*\d)[A-Z0-9][A-Z0-9-]{4,}$/;

/** A maker as a word: "motorola" is "Motorola", "OnePlus" stays; the platform gives it in whatever case the maker chose. */
function makerWord(maker: string): string {
  const text = maker.trim();
  return text === text.toLowerCase() ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : text;
}

/** What a Samsung code or a Mac's web model is called, or undefined for anything a person may have typed. */
function knownName(text: string): string | undefined {
  if (SAMSUNG_CODE.test(text)) {
    return SAMSUNG[text.slice(0, 7)] ?? `Samsung ${text}`;
  }
  return text === "Macintosh" ? "Mac" : undefined;
}

/**
 * The model as a person would say it: Samsung's code by its name, or with its maker's when the name isn't known; another maker's raw code with
 * its maker's name; a Mac's web model by what it is. A name that is already words ("Pixel 9", "motorola razr fold 2026") only has its maker's
 * first letter raised.
 */
export function friendlyModel(model: string, maker?: string | null): string {
  const text = model.trim();
  const known = knownName(text);
  if (known !== undefined) {
    return known;
  }
  const brand = maker === undefined || maker === null ? "" : maker.trim();
  if (brand !== "" && MAKER_CODE.test(text)) {
    return `${makerWord(brand)} ${text}`;
  }
  const first = text.split(" ", 1)[0] ?? "";
  return first !== "" && first === first.toLowerCase() && /^(?:motorola|samsung|xiaomi|oneplus|oppo|google|nokia|sony|huawei|honor|asus|lenovo)$/.test(first)
    ? `${makerWord(first)}${text.slice(first.length)}`
    : text;
}

/** A system name only when it is one: Android on some phones says its build fingerprint here. */
export function plainSystem(os: string | undefined): string | undefined {
  return os !== undefined && /^\p{L}[\p{L} ]{0,19}$/u.test(os) ? os : undefined;
}

const VERSION = /^\d+(?:\.\d+)*$/;

/** What the lab terminal on a computer called itself before it said what it is. */
const OLD_TERMINAL = "Debug Agent";
export const TERMINAL_NAME = "Debug terminal";

/** A browser's label, "Chrome on macOS": the browser and the system its User-Agent names. */
const BROWSER_LABEL =
  /^((?:Headless )?Chrome|Safari|Firefox|Edge|Opera|Vivaldi|Samsung Internet|DuckDuckGo) on (macOS|iOS|iPadOS|Windows|Android|Linux|ChromeOS)(?: [\d.]+)?$/;
/** Whether `label` is what a browser writes for itself, "Chrome on macOS" (or "Chrome on Mac" as it is read): no name a person typed. */
export function isBrowserLabel(label: string): boolean {
  return (
    BROWSER_LABEL.test(label) ||
    BROWSER_LABEL.test(
      label
        .replace(/ on Mac$/, " on macOS")
        .replace(/ on iPhone$/, " on iOS")
        .replace(/ on iPad$/, " on iPadOS"),
    )
  );
}

const COMPUTER_WORDS: ReadonlyMap<string, string> = new Map([
  ["macOS", "Mac"],
  ["iOS", "iPhone"],
  ["iPadOS", "iPad"],
]);

/**
 * A label as a person reads it. One written before `friendlyModel` and `plainSystem`, read as the device would write it now: "SM-F976U1 on
 * samsung/q8quew/q8q:17/…" is "Galaxy Z Fold8 Ultra on Android 17", and a desktop window's "Macintosh on macOS 10.15.7" is "Mac". A browser is
 * "Chrome on Mac" or "Safari on iPhone", the way people say them. Any other label, a name the person typed included, is returned as it is.
 */
export function tidyLabel(label: string): string {
  if (label === OLD_TERMINAL) {
    return TERMINAL_NAME;
  }
  if (BROWSER_LABEL.test(label)) {
    return browserName(label);
  }
  const at = label.indexOf(" on ");
  if (at < 1) {
    return knownName(label) ?? label;
  }
  const model = label.slice(0, at);
  const system = label.slice(at + 4);
  // "model on system" is what a device writes: its model is a model, not a name someone typed
  const isFingerprint = FINGERPRINT.test(system);
  const name = SYSTEMS.test(system) || isFingerprint ? friendlyModel(model) : (knownName(model) ?? model);
  if (name === "Mac" && /^macOS \d/.test(system)) {
    // the desktop app's window: not the Mac Sylo works on (that one is listed by the name it gave), and not a browser
    return DESKTOP_APPS.macos;
  }
  if (isFingerprint) {
    return androidLabel(name, system);
  }
  return name === model ? label : `${name} on ${system}`;
}

/**
 * A browser's label as people say it ("Safari on iOS" is "Safari on iPhone"), and any other label exactly as it is. Only a label that is a browser
 * and a system and nothing else changes, so the approval card can show a joiner's own word in the name the Devices list will call it, without
 * reading a model or a maker's name into text the joiner wrote.
 */
export function browserName(label: string): string {
  return label.replace(BROWSER_LABEL, (_all, app: string, os: string) => `${app} on ${COMPUTER_WORDS.get(os) ?? os}`);
}

/** `brand/product/device:17/build/…` is a build fingerprint: it says the Android version between the first colon and the slash after it. */
function androidLabel(name: string, fingerprint: string): string {
  const colon = fingerprint.indexOf(":");
  const found = colon < 0 ? "" : fingerprint.slice(colon + 1, fingerprint.indexOf("/", colon));
  return VERSION.test(found) ? `${name} on Android ${found}` : `${name} on Android`;
}

/** What the desktop app is called as a device, on each system. Another row, a Mac Sylo works on, is called by the name that Mac gave. */
export const DESKTOP_APPS: Readonly<Record<"macos" | "windows" | "linux", string>> = Object.freeze({
  macos: "Sylo on Mac",
  windows: "Sylo on Windows",
  linux: "Sylo on Linux",
});
const DESKTOP_NAMES: ReadonlySet<string> = new Set(Object.values(DESKTOP_APPS));

/** Whether a name is only what the desktop app calls itself as a device ("Sylo on Mac"), which no one chose: the Mac's own name is the better one. */
export function isDesktopDefaultName(name: string): boolean {
  return DESKTOP_NAMES.has(name);
}

/** An Android build fingerprint, `brand/product/device:17/build/…`, and nothing a person would type. */
const FINGERPRINT = /^[^/\s]+\/[^/\s]+\/[^/\s]+:[\d.]+\//;

const SYSTEMS = /^(?:Android|iOS|iPadOS|macOS|Windows|Linux|ChromeOS)\b/;

/** A label in two: what the device is, and the system it runs when the label says one (a browser's label is one name: "Chrome on macOS"). */
export function splitLabel(label: string): { readonly name: string; readonly system?: string } {
  // "Sylo on Windows" is the desktop app's one name, as "Sylo on Mac" is, not a device called "Sylo"
  if (DESKTOP_NAMES.has(label)) {
    return { name: label };
  }
  if (BROWSER_LABEL.test(label)) {
    // "Edge on Windows" is the browser's one name, as "Safari on iPhone" is: only a device's model is split from its system
    return { name: label };
  }
  const at = label.lastIndexOf(" on ");
  const system = label.slice(at + 4);
  return at > 0 && SYSTEMS.test(system) ? { name: label.slice(0, at), system } : { name: label };
}
