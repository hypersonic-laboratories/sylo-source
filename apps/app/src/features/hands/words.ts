/**
 * Computer use's words, in one place: setup, the Settings tab and a folder's page say the same thing the same way. `name` is what the person
 * calls their Sylo, mid-sentence ("your Sylo" before it has a name); `Name` is the same at a sentence's start.
 *
 * They say what the Mac's host does and no more (docs/specs/device-host/v1.md): what it reads goes to your Sylo and, for each step, to the
 * companies the app's one list names (features/privacy/disclosure); pictures of windows stay on the Mac.
 *
 * In a PC's window (./here) the words that name this computer say PC, and its bin is the Recycle Bin; what only a Mac has (macOS's permissions,
 * Full Disk Access) is not drawn there.
 */
import { t } from "@lingui/core/macro";
import type { FolderClass, OpClass, PermissionStatus, Refusal, TokenWhy, Verdict } from "@/core/desktop/hands-commands";

import { PC_HERE } from "./here";

export const tabTitle = (): string => t`Computer use`;

export const verdictWord = (): Record<Verdict, string> => ({ allow: t`Allow`, ask: t`Ask`, deny: t`Deny` });

/** The kinds of action in a folder, as rows. */
export const folderClassTitle = (): Record<FolderClass, string> => ({
  see: t`Read files`,
  change: t`Make and change files`,
  delete: PC_HERE ? t`Move to the Recycle Bin` : t`Move to the Trash`,
});

/** Under a row, what its setting means. */
export function verdictLine(_cls: OpClass, verdict: Verdict): string {
  if (verdict === "deny") return t`Never`;
  return verdict === "allow" ? t`Without asking` : t`Asks you first`;
}

/** Under a row whose choice waits for the person's answer on the Mac. */
export const waitingLine = (): string => (PC_HERE ? t`Waiting for your OK on this PC…` : t`Waiting for your OK on this Mac…`);

export const folderPart = (): Record<FolderClass, Record<Verdict, string>> => ({
  see: { allow: t`Reads`, ask: t`Asks to read`, deny: t`Can’t read` },
  change: { allow: t({ message: "Changes", context: "an app may change files without asking" }), ask: t`Asks to change`, deny: t`Can’t change` },
  delete: PC_HERE
    ? { allow: t`Moves to the Recycle Bin`, ask: t`Asks before the Recycle Bin`, deny: t`Never moves to the Recycle Bin` }
    : { allow: t`Moves to the Trash`, ask: t`Asks before the Trash`, deny: t`Never trashes` },
});
export const syloFolderLine = (): string => t`Makes and changes files here`;
/** Under a folder's rows: what the host keeps out of every folder (its home's Library on a Mac, all of AppData on a PC, and hidden files on both). */
export const offLimitsNote = (): string =>
  PC_HERE ? t`Hidden files and your AppData folder stay off limits, in every folder.` : t`Hidden files and your Library stay off limits, in every folder.`;

/** Why this Mac didn't link, said plainly where setup and the status card are (the host's `why`, hands-commands.ts). */
export const linkWhyLine = (why: TokenWhy): string => {
  switch (why) {
    case "wrong_env":
      return PC_HERE
        ? t`This PC is signed in to a different Sylo environment than this app. Sign in again with the right one.`
        : t`This Mac is signed in to a different Sylo environment than this app. Sign in again with the right one.`;
    case "other_account":
      return PC_HERE
        ? t`This PC is linked to a different account. Sign in to that account here, or unlink the PC first.`
        : t`This Mac is linked to a different account. Sign in to that account here, or unlink the Mac first.`;
    case "no_account":
      return t`This sign-in has no account to link to yet. Finish signing in, then try again.`;
    case "expired":
    case "not_yet_valid":
      return PC_HERE
        ? t`This PC’s clock and the sign-in don’t agree. Check the date and time, then try again.`
        : t`This Mac’s clock and the sign-in don’t agree. Check the date and time, then try again.`;
    case "malformed":
    case "wrong_audience":
      return PC_HERE ? t`This PC didn’t accept the sign-in. Sign out and in again.` : t`This Mac didn’t accept the sign-in. Sign out and in again.`;
  }
};

/** The status card. Its words are read where they are drawn, so a change of language shows at once. */
export const STATUS = {
  new: {
    get title() {
      return t`Not set up`;
    },
    line: (name: string) =>
      PC_HERE
        ? t`Set up ${name} on this PC. It can then use your apps and your files.`
        : t`Set up ${name} on this Mac. It can then use your apps and your files.`,
  },
  unlinked: {
    get title() {
      return t`Not linked yet`;
    },
    line: (name: string) => keptHere(cap(name)),
  },
  paused: {
    get title() {
      return t`Paused`;
    },
    line: (name: string) => {
      const Name = cap(name);
      return PC_HERE ? t`${Name} can’t do anything on this PC until you resume.` : t`${Name} can’t do anything on this Mac until you resume.`;
    },
  },
  asking: {
    get title() {
      return t`Waiting for you`;
    },
    line: () => (PC_HERE ? t`Your PC is asking you something in a panel of its own.` : t`Your Mac is asking you something in a panel of its own.`),
  },
  working: {
    title: (app: string | undefined) => (app ? t`On · Working in ${app}` : t`On · Working`),
    line: () => t`Activity shows each step as it happens.`,
  },
  needs: {
    get title() {
      return t`Not allowed yet`;
    },
    line: (name: string, lacking: readonly string[] = []) => {
      const Name = cap(name);
      const what = list(lacking);
      return lacking.length ? t`${Name} needs ${what} to work on this Mac. Turn it on below.` : t`Turn on a permission below, so ${name} can work on this Mac.`;
    },
  },
  on: {
    get title() {
      return t`On`;
    },
    line: (name: string) => {
      const Name = cap(name);
      return t`${Name} can use your apps and your files when you ask.`;
    },
  },
};

/** A permission's row: why, and what happens without it.  */
export const PERMISSION = {
  accessibility: {
    get title() {
      return t`Accessibility`;
    },
    why: (name: string) => t`So ${name} can open apps, click and type like you do, and read what their windows show.`,
    without: (Name: string) => t`Without it, ${Name} can’t click or type in apps.`,
    /** The one line under the title on the permission page. */
    short: (name: string) => t`So ${name} can click and type in apps.`,
  },
  fullDiskAccess: {
    get title() {
      return t`Full Disk Access`;
    },
    why: (name: string) => t`So ${name} can read Messages without opening a chat, and work in your files without macOS asking each time.`,
    without: () => t`Without it, Desktop, Documents, Downloads, other disks and your Messages history stay off limits.`,
    short: (name: string) => t`So ${name} can read your Messages history and work in Desktop, Documents and other disks.`,
  },
  screenRecording: {
    get title() {
      return t`Screen Recording`;
    },
    why: (name: string) => t`So ${name} can see what a window shows. The pictures stay on this Mac.`,
    without: (Name: string) => t`Without it, ${Name} can’t see a window, only its text.`,
    short: (name: string) => t`So ${name} can see what a window shows.`,
  },
  calendars: {
    get title() {
      return t`Calendars`;
    },
    why: (name: string) => t`So ${name} can read and change your events.`,
  },
  contacts: {
    get title() {
      return t`Contacts`;
    },
    why: (name: string) => t`So ${name} can look people up.`,
  },
};

/**
 * Browser access: the first row of the list. It is not one of macOS's, but it sits in the same list so it is clear that browsing in the
 * person's own Chrome goes through the Sylo extension, not through control of the Chrome app. It comes first because it is the
 * easiest to do (no macOS prompt, no reopening) and the one that gets past the sites that block the cloud browser.
 */
export const BROWSER_ACCESS = {
  get title() {
    return t`Browser access`;
  },
  short: (name: string) => t`So ${name} can use the sites you're signed in to, even ones that block the cloud browser.`,
  /** The extension is in Chrome and waits to be connected. */
  waiting: (asks: boolean) => (asks ? t`Open Chrome, then approve the connection here.` : t`Click the Sylo icon in Chrome, then type its code here.`),
  get add() {
    return t`Add`;
  },
  /** The extension is added and waits for its ask. */
  get connect() {
    return t`Connect`;
  },
  /** Paired: online, or paired with Chrome closed. */
  done: {
    get connected() {
      return t`Connected`;
    },
    get added() {
      return t`Added`;
    },
  },
};

/**
 * Apps: macOS's own question, once for each of the apps your Sylo works in most, asked together here while the person is at the Mac so none
 * comes up in the middle of something they asked for from their phone. Not one of the permissions above, and optional: macOS asks about any
 * app the first time your Sylo works in it.
 */
export const APPS_ACCESS = {
  get title() {
    return t`Apps`;
  },
  short: (name: string) => t`So ${name} can work in Notes, Mail and Messages. macOS asks once for each, now.`,
  get allow() {
    return t`Allow`;
  },
  /** Every question was shown: what the person answered is macOS's to hold. */
  get done() {
    return t`Asked`;
  },
};

/** Full Disk Access's small tag: the page can be finished without it. */
export const optionalTag = (): string => t`Optional`;

/** Full Disk Access's status word when macOS doesn't say where it stands. */
export const unconfirmed = (): string => t`Not confirmed yet`;

export const permissionStatus = (): Record<PermissionStatus, string> => ({
  granted: t`Allowed`,
  notAsked: t`Not allowed yet`,
  denied: t`Not allowed`,
  notGranted: t`Not allowed yet`,
  unknown: t`Not allowed yet`,
});

/** Screen Recording or Full Disk Access granted while Sylo runs: macOS applies it once Sylo reopens. `quit`: where the window can't reopen itself. */
export const REOPEN = {
  get title() {
    return t`Reopen Sylo`;
  },
  line: (waiting: readonly string[]) => {
    const which = waiting.join(" or ");
    return t`Turned on ${which}? It works once Sylo reopens.`;
  },
  get action() {
    return t`Reopen`;
  },
  get quit() {
    return t`Quit Sylo and open it again to finish.`;
  },
};

/** A permission found missing, told once in Computer use. `title` is the permission's. */
export const NOTICE = {
  off: (title: string) => {
    const Title = cap(title);
    return t`${Title} was turned off.`;
  },
  needed: (Name: string, title: string) => t`${Name} needed ${title} just now, and it’s off.`,
  unknown: (Name: string) => t`${Name} needed a macOS permission just now, and it’s off.`,
  get dismiss() {
    return t`Dismiss`;
  },
};

/** The desktop window's sidebar row. */
export const THIS_MAC = {
  get title() {
    return PC_HERE ? t`This PC` : t`This Mac`;
  },
  state: {
    get setUp() {
      return t`Set up`;
    },
    get ready() {
      return t`Ready`;
    },
    get needsPermission() {
      return t`Needs permission`;
    },
    get paused() {
      return t`Paused`;
    },
  },
  /** What a linked Mac says beside its dot while its connection is not up: it tries again by itself. */
  link: {
    get reconnecting() {
      return t`Reconnecting`;
    },
    get offline() {
      return t`Offline`;
    },
  },
  /** Setup was left part-way: the row says so, and opens it where it was left. */
  get resume() {
    return t`Continue setup`;
  },
  /** Needs permission, naming what: one name, or how many. */
  needs: (lacking: readonly string[]) => {
    const first = lacking[0];
    const count = lacking.length;
    return count === 1 ? t`Needs ${first}` : t`Needs ${count} permissions`;
  },
};

/** Under a card once System Settings was opened for it, and until it is on. */
export const POINTING = {
  get line() {
    return t`Switch it on in System Settings.`;
  },
  get again() {
    return t`Show me again`;
  },
};
/** Resets one permission's entry for this copy of Sylo, so macOS asks again. */
export const START_OVER = {
  get action() {
    return t`Start over`;
  },
  get hint() {
    return t`Clears this permission for Sylo, so macOS asks again`;
  },
  get done() {
    return t`Cleared. Press Enable to turn it on again.`;
  },
};
/** A permission card's one button: it opens System Settings at that pane, with the guide over it. */
export const enable = (): string => t`Enable`;
export const settingsAction = (): string => t`Open Settings`;

/**
 * After the Mac refused a request. A No (or a closed confirmation, or a cancelled picker) needs no words: nothing changed, and the control
 * shows it. Not being supported isn't an error either.
 */
export const refusalNote = (): Record<Refusal, string | undefined> => ({
  declined: undefined,
  closed: undefined,
  cancelled: undefined,
  unsupported: undefined,
  busy: PC_HERE ? t`Answer the question on your PC first.` : t`Answer the question on your Mac first.`,
  throttled: t`Too many changes were turned down. Try again in 10 minutes.`,
  changed: PC_HERE
    ? t`Your settings changed while your PC asked, so nothing was changed. Try again.`
    : t`Your settings changed while your Mac asked, so nothing was changed. Try again.`,
  not_saved: PC_HERE ? t`This PC couldn’t save that. Try again.` : t`This Mac couldn’t save that. Try again.`,
  protected: t`That one is off limits.`,
  not_installed: PC_HERE ? t`That app isn’t on this PC.` : t`That app isn’t on this Mac.`,
  not_chosen: t`That isn’t chosen any more.`,
  not_a_vault: t`That folder isn’t an Obsidian vault. Choose the folder that holds your notes and a .obsidian folder.`,
  invalid: t`That didn’t work. Try again.`,
  unavailable: t`That isn’t available here.`,
  // only the page's own relink after a device move asks for it, and says nothing to the person
  not_this_mac: undefined,
});

/** A tightening the Mac applied but couldn't write down. */
export const notKept = (): string =>
  PC_HERE
    ? t`In effect now, but this PC couldn’t save it, so it may not last a restart.`
    : t`In effect now, but this Mac couldn’t save it, so it may not last a restart.`;

/** Said once the Mac reset settings it couldn't read. */
export const RESET_NOTICE = () =>
  PC_HERE
    ? t`Computer use settings on this PC couldn’t be read, so they were reset.`
    : t`Computer use settings on this Mac couldn’t be read, so they were reset.`;

/**
 * The tab's foot: that any app will do, that it can run a program and when one runs, where it never works, and when it asks. Pages, mail and messages can try to trick it, so a send or delete after reading one waits for the person's word in the chat, and a program that changes things runs only on the person's own words.
 * A PC's hands run no program and install nothing; they keep out of Settings, Windows Security, password managers and Sylo, and work in the person's own folder.
 */
export const NEVER = (Name: string) => (PC_HERE ? neverOnPc(Name) : neverOnMac(Name));
const neverOnPc = (Name: string) =>
  t`${Name} can use any app on this PC except Settings, Windows Security, password managers and the Sylo app itself, and work in the files in your home folder. When a step needs your OK, it asks you on this PC, in a panel of its own that nothing on this page can answer. After reading a page, mail or message, which can try to trick ${Name}, it checks with you in the chat before it sends or deletes anything.`;
const neverOnMac = (Name: string) =>
  t`${Name} can use any app on this Mac once macOS allows it, except System Settings, password managers and the Sylo app itself. It can also write and run a program on this Mac, as you, with your files and apps: one that only looks can’t change anything, reach the network, read the Keychain or press a key, and one that does runs only on your own words, never on what a page, mail or message says. It asks you on this Mac only before it pays or installs something, in a panel of its own that nothing on this page can answer. After reading a page, mail or message, which can try to trick ${Name}, it checks with you in the chat before it sends or deletes anything.`;

/** Said above the three permission rows: short, and true of each row's button; once every row is allowed, there is nothing left to press. */
export const permissionLede = (): string => t`Each one needs your OK. You can turn any off later.`;
export const permissionLedeDone = (): string => t`Everything macOS asks for is allowed. You can turn any off later in System Settings.`;

export const SETUP = {
  intro: {
    title: (name: string) => t`Let ${name} use this computer`,
    lede: () => (PC_HERE ? t`It can use any app on this PC.` : t`It can use any app on this Mac once macOS allows it.`),
    get go() {
      return t`Set up`;
    },
    get later() {
      return t`Not now`;
    },
  },
  permissions: {
    title: (name: string) => t`Let ${name} use this Mac like you do`,
    lede: (allowed = false) => (allowed ? permissionLedeDone() : permissionLede()),
  },
  folder: {
    get title() {
      return t`Your files`;
    },
    lede: (Name: string) => t`${Name} can use any app on this Mac. It asks you first only for a payment or your Vault.`,
  },
  done: {
    get title() {
      return PC_HERE ? t`All set on this PC` : t`All set on this Mac`;
    },
    /** Said only when the Mac says Sylo opens at login now (`atLogin`): a default that did not apply, or that was turned off, is not claimed. */
    linked: (atLogin: boolean) =>
      atLogin
        ? t`Try it here or from your phone: “What’s on my calendar tomorrow?” Sylo opens when you log in; you can turn that off in Settings.`
        : t`Try it here or from your phone: “What’s on my calendar tomorrow?”`,
    unlinked: (name: string) => keptHere(cap(name)),
    get close() {
      return t`Done`;
    },
  },
  get next() {
    return t`Continue`;
  },
  get back() {
    return t`Back`;
  },
  step: (at: number, of: number) => t`Step ${at} of ${of}`,
};

/** Names in a sentence: "A", "A and B", "A, B and C". */
function list(items: readonly string[]): string {
  const head = items.slice(0, -1).join(", ");
  const last = items[items.length - 1];
  return items.length <= 1 ? (items[0] ?? "") : t`${head} and ${last}`;
}

/** Setup was made here but the computer isn't linked yet: the choices wait on it. */
function keptHere(Name: string): string {
  return PC_HERE
    ? t`Your choices are kept on this PC. ${Name} can use them once this PC is linked to it.`
    : t`Your choices are kept on this Mac. ${Name} can use them once this Mac is linked to it.`;
}

/** A name at a sentence's start ("Your Sylo …"). */
function cap(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Settings and setup, Files: what reaches your files is Full Disk Access, said as plain information. */
export const FILES = {
  get title() {
    return t`Files`;
  },
  get home() {
    return t`Your home folder`;
  },
  on: (Name: string) => t`${Name} can work in your files because Full Disk Access is on.`,
  off: (Name: string) => t`${Name} can work in your home folder. With Full Disk Access it can work in Desktop, Documents and Downloads too.`,
  unknown: (Name: string) => t`${Name} can work in your home folder. Desktop, Documents and Downloads need Full Disk Access.`,
  /** On a PC, which guards no place of the home folder from Sylo, the same everywhere. */
  pc: (Name: string) => t`${Name} can work in the files in your home folder.`,
  /** The line for what the Mac said about Full Disk Access: only a plain "not granted" says it is off. A PC has no Full Disk Access. */
  line: (Name: string, status: string) =>
    PC_HERE ? FILES.pc(Name) : status === "granted" ? FILES.on(Name) : status === "unknown" ? FILES.unknown(Name) : FILES.off(Name),
};
