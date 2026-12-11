import { t } from "@lingui/core/macro";

/**
 * Every word of where your Sylo lives, in one place: short, plain, one line where one will do. "Home", "host", "server", "pod" and
 * "self-host" are never said; a computer is a computer, and the cloud is the cloud.
 */

/** The download page as a person reads it out: no `https://`, as each environment's page is (core/config/endpoints.ts). */
export function shownUrl(url: string): string {
  return url.replace(/^https:\/\//, "");
}

/**
 * What can hold your Sylo in this version: a Mac or a PC (release.ts `computerHomeAvailable`; release.test.ts holds the versions to
 * `COMPUTER_HOME_MIN_MACOS` and `COMPUTER_HOME_MIN_WINDOWS`). The one place the words name them, so the day another system can, these lines
 * change and nothing else. A PC is what Windows calls itself ("This PC"); Linux is none of them.
 */
export const HOLDS = {
  get kind() {
    return t`Mac or PC`;
  },
  get needs() {
    return t`Needs a Mac with macOS 14 or later, or a PC with Windows 11 or later.`;
  },
} as const;

export const WHERE = {
  get title() {
    return t`Where should your Sylo live?`;
  },
  get lede() {
    return t`Your Sylo and everything it knows about you are kept there.`;
  },
  computer: {
    get title() {
      return t`On your computer`;
    },
    get line() {
      return t`Most private. Your Sylo and your data live on a computer you own.`;
    },
    get detail() {
      return t`Needs a computer that stays on and online.`;
    },
  },
  cloud: {
    get title() {
      return t`In the cloud`;
    },
    get line() {
      return t`Easiest. Always on, nothing to set up, and free to start.`;
    },
    get detail() {
      return t`Stored encrypted. Your Sylo opens it only when you allow.`;
    },
  },
  get go() {
    return t`Next`;
  },
} as const;

/**
 * The computer while it is Coming soon (release.ts `onboarding.where: "soon"`): its badge, and the sheet its card opens. Nothing here says a
 * Sylo started in the cloud can move to a computer later: that move isn't built, so it isn't promised.
 */
export const SOON = {
  get badge() {
    return t`Coming soon`;
  },
  get title() {
    return t`On your computer is coming soon`;
  },
  get line() {
    return t`Your Sylo and your data, on a computer you own. We can tell you when it is ready.`;
  },
  get cloud() {
    return t`Start in the cloud`;
  },
  get tell() {
    return t`Tell me when it is ready`;
  },
  get told() {
    return t`We will tell you`;
  },
} as const;

export const WHICH = {
  get title() {
    return t`Which computer should it live on?`;
  },
  get lede() {
    return t`Your Sylo is there whenever that computer is on and online.`;
  },
  this: {
    get title() {
      return t`This computer`;
    },
    get line() {
      return t`Set it up here, now.`;
    },
  },
  other: {
    get title() {
      return t`Another computer`;
    },
    get line() {
      const kind = HOLDS.kind;
      return t`A ${kind} that stays on, like a desktop.`;
    },
  },
  get go() {
    return t`Next`;
  },
} as const;

export const SETUP = {
  get title() {
    return t`Set it up on your computer`;
  },
  get titleOther() {
    return t`Install Sylo on that computer`;
  },
  get lede() {
    return t`Your Sylo moves in there. You keep using Sylo here.`;
  },
  get open() {
    return t`Open this link on your computer`;
  },
  get openOther() {
    return t`Open this link on that computer`;
  },
  get install() {
    return t`Install Sylo and sign in with the same account`;
  },
  /** Under the link, wherever the other computer is set up from: only a Mac or a PC can take your Sylo in. */
  get needs() {
    return HOLDS.needs;
  },
  get copy() {
    return t`Copy`;
  },
  get send() {
    return t`Send the link to my computer`;
  },
  get shareMessage() {
    return t`Install Sylo on this computer:`;
  },
  get did() {
    return t`I did it`;
  },
  get cloud() {
    return t`Use the cloud instead`;
  },
} as const;

export const WAITING = {
  // the computer signed in and showed its code (the join notice, signed-in.ts): a phone's words, then a window's that types the code
  get asking() {
    return t`Your computer is asking to join`;
  },
  get askingType() {
    return t`That computer is asking to join`;
  },
  get askingLine() {
    return t`It signed in. Scan or enter the code it shows.`;
  },
  get askingLineType() {
    return t`It signed in. Enter the code it shows.`;
  },
  get signedIn() {
    return t`Your computer signed in`;
  },
  get signedInType() {
    return t`That computer signed in`;
  },
  get title() {
    return t`Waiting for your computer`;
  },
  get back() {
    return t`Picked up where you left off`;
  },
  get steps() {
    return [t`Link ready`, t`Your computer signs in and shows a code`, t`You scan or type its code here`, t`Your Sylo moves in`];
  },
  get stepsType() {
    return [t`Link ready`, t`That computer signs in and shows a code`, t`You type its code here`, t`Your Sylo moves in`];
  },
  get kept() {
    return t`We keep your place. Close the app any time.`;
  },
  get go() {
    return t`Scan or enter the code`;
  },
  get goType() {
    return t`Enter the code`;
  },
  get again() {
    return t`Send the link again`;
  },
  get cloud() {
    return t`Use the cloud instead`;
  },
} as const;

export const APPROVE = {
  get title() {
    return t`Approve your computer`;
  },
  get scan() {
    return t`Scan`;
  },
  get type() {
    return t`Type`;
  },
  get ledeScan() {
    return t`Scan the code your computer shows. Only approve a computer you're looking at.`;
  },
  get ledeType() {
    return t`Type the code your computer shows. Only approve a computer you're looking at.`;
  },
  get codeLabel() {
    return t`The code your computer shows`;
  },
  get check() {
    return t`Next`;
  },
  get changes() {
    return t`The code changes every minute.`;
  },
  get confirm() {
    return t`You confirm with Face ID or your passcode next.`;
  },
  get approve() {
    return t`Approve`;
  },
  get decline() {
    return t`Not mine`;
  },
  get finding() {
    return t`Checking the code…`;
  },
  get waiting() {
    return t`Waiting for your computer…`;
  },
  get adding() {
    return t`Approved. Your computer is finishing joining…`;
  },
} as const;

export const CONNECTED = {
  // this device's own chain names a different device than the one approved, or this device can't tell which one was approved: no claim
  elsewhere: (computer: string) => t`Your Sylo went to another device, not ${computer}.`,
  get elsewhereLine() {
    return t`If you don't know that device, remove it in Settings, Devices.`;
  },
  get unknown() {
    return t`This device couldn't tell which computer you approved.`;
  },
  get moving() {
    return t`Moving your Sylo in…`;
  },
  get movingLine() {
    return t`Your computer is setting up. Keep it on and online.`;
  },
  title: (computer: string) => t`Your Sylo lives on ${computer} now`,
  get line() {
    return t`This device connects to it by itself from now on.`;
  },
  get online() {
    return t`Online`;
  },
  get go() {
    return t`Next`;
  },
  failed: (computer: string) => t`Your Sylo couldn't move in on ${computer}.`,
  offline: (computer: string) => t`${computer} isn't online. Keep it on and connected, then try again.`,
  get retry() {
    return t`Try again`;
  },
  get again() {
    return t`Enter its code again`;
  },
  get cloud() {
    return t`Use the cloud instead`;
  },
} as const;

export const ALLOW = {
  get eyebrow() {
    return t`This computer`;
  },
  get title() {
    return t`Let your Sylo work on this Mac`;
  },
  get lede() {
    return t`Allow what macOS asks for, once. You can turn any off in System Settings.`;
  },
  get go() {
    return t`Next`;
  },
  get goHint() {
    return t`Turns on when both are allowed`;
  },
  /** Hosting needs none of these: only Computer use does, so the page can be passed without them (Computer use asks again from its row). */
  get later() {
    return t`Set up later`;
  },
} as const;

/**
 * Keep it on. Each line is what the computer does once your Sylo lives here, a Mac and a PC alike: the background process that holds it, not
 * the window, keeps the computer awake on power (never on battery, and never the screen), starts again at every login (launchd on a Mac, a
 * login task on a PC), and keeps running when the window closes or the app quits. Only moving your Sylo off it stops it. `computer` is this
 * computer as its window names it ("this Mac", "this PC": core/home/copy.ts `thisComputer`).
 */
export const KEEP_ON = {
  title: (computer: string) => t`Keep ${computer} on and plugged in`,
  lede: (computer: string) => t`Your Sylo is only there while ${computer} is awake and online.`,
  awake: {
    get title() {
      return t`Stays awake while plugged in`;
    },
    get line() {
      return t`The screen can still sleep. On battery, it sleeps as usual.`;
    },
  },
  restart: {
    get title() {
      return t`After a restart`;
    },
    get line() {
      return t`Your Sylo wakes when you log in.`;
    },
  },
  get closing() {
    return t`Closing or quitting keeps your Sylo running. To stop, move it to the cloud in Settings.`;
  },
  get go() {
    return t`Set up`;
  },
} as const;

export const MOVING = {
  get title() {
    return t`Moving your Sylo in`;
  },
  get lede() {
    return t`This takes a minute. Leave this window open.`;
  },
  /** Each step as it is under way, then once done, on `computer` ("this Mac", "this PC"). */
  steps: (computer: string) => ({
    space: [t`Making a private space on ${computer}`, t`Made a private space on ${computer}`],
    get keys() {
      return [t`Making your keys`, t`Made your keys`];
    },
    get moving() {
      return [t`Moving your Sylo in`, t`Moved your Sylo in`];
    },
    get checking() {
      return [t`Checking the connection`, t`Connection checked`];
    },
    /** The window's own last step (ready.ts): under way until the chat answers your Sylo on the computer. */
    get ready() {
      return [t`Waking your Sylo`, t`Your Sylo is awake`];
    },
  }),
  failed: (computer: string) => t`Your Sylo couldn't move in on ${computer}.`,
  get retry() {
    return t`Try again`;
  },
  get cloud() {
    return t`Use the cloud instead`;
  },
  /** Past the last step's bound: on to the app anyway, where the chat answers once your Sylo does. */
  get anyway() {
    return t`Next`;
  },
} as const;

/**
 * The move back's own window, built from the move in's (features/settings/home/MovingToCloud.tsx): what only it says. Its steps and why a move
 * stopped are core/home/copy.ts's, its lede before the hand-over and Try again are `MOVING`'s. `computer` is "this Mac" or "this PC".
 */
export const TO_CLOUD = {
  get title() {
    return t`Moving your Sylo to the cloud`;
  },
  /** Past the hand-over: the computer is no longer needed. */
  get canClose() {
    return t`You can close this window. The cloud finishes by itself.`;
  },
  get close() {
    return t`Close`;
  },
  /** A move that stopped before the hand-over: nothing moved. */
  stay: (computer: string) => t`Stay on ${computer}`,
} as const;

/** Every sentence above but the Coming soon ones, for the copy lint's test (`soonWords` has those). */
export function allWords(): string[] {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === "string") out.push(v);
    else if (typeof v === "function") walk((v as (s: string) => unknown)("Jack's MacBook Air"));
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  [WHERE, WHICH, SETUP, WAITING, APPROVE, CONNECTED, ALLOW, KEEP_ON, MOVING, TO_CLOUD].forEach(walk);
  return out;
}

/** The Coming soon words: the only place the app says the computer is coming. */
export function soonWords(): string[] {
  return Object.values(SOON);
}
