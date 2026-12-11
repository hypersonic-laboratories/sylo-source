// Every word of "Sylo in your Chrome" (getters, read where they are drawn, so a change of language shows at once): plain, one idea to a line. The extension is "the Sylo extension" or "Sylo in Chrome";
// what it does underneath is never named, and Chrome's own words (its address, its Developer mode switch) are said as Chrome says them.
import { t } from "@lingui/core/macro";

export const CHROME = {
  /** The one screen's heading, in setup and on the card in Settings. */
  get title() {
    return t`Add Sylo to your Chrome`;
  },
  lede: (name: string) => t`It's the best way for ${name} to use the web for you.`,
  /** Why, one idea to a line: the three things the extension gives. */
  why: {
    signedIn: (name: string) => t`${name} can use the sites you're already signed in to.`,
    get blocked() {
      return t`Some sites block the cloud browser. Your own Chrome gets through.`;
    },
    get waits() {
      return t`It waits for you at payments and sign-ins.`;
    },
  },
  get recommended() {
    return t`Recommended`;
  },
  get later() {
    return t`You can add it later in Settings`;
  },
  get skip() {
    return t`Skip for now`;
  },
  get notNow() {
    return t`Not now`;
  },
  get next() {
    return t`Continue`;
  },
  /** Where the card lives in Settings, and what Computers calls it. */
  get settingsTitle() {
    return t`Chrome on this computer`;
  },
  chromeUrl: "chrome://extensions",
  /** Chrome's own page can't be opened from here, so the address is copied. */
  get copy() {
    return t`Copy chrome://extensions`;
  },
  noChrome: {
    get title() {
      return t`Chrome isn't on this computer`;
    },
    get line() {
      return t`Install Google Chrome, then come back. Or skip this for now.`;
    },
    get go() {
      return t`Get Chrome`;
    },
    get have() {
      return t`I have Chrome`;
    },
  },
  /** The extension's Chrome Web Store page: the way it is added. */
  store: {
    get which() {
      return t`Opens the Sylo page in the Chrome Web Store. Choose Add to Chrome there, then come back here.`;
    },
    get go() {
      return t`Add to Chrome`;
    },
    /** Said once, under the button: what happens when it is added. */
    get after() {
      return t`Sylo then asks to connect, and you approve it here. No code to type.`;
    },
    /** Where this computer can't start the ask by itself: Chrome shows a code. */
    get afterCode() {
      return t`Then click the Sylo icon in Chrome and type the code it shows here.`;
    },
    /** Added already, but turned off in Chrome (the Mac does not count it as added). */
    get off() {
      return t`Already added but turned off? Turn Sylo on at chrome://extensions.`;
    },
  },
  /** Only a build with no store page: it is added by hand, and the page says so. */
  unpacked: {
    get which() {
      return t`This build adds Sylo by hand instead of from the Chrome Web Store. It takes a minute.`;
    },
    get steps() {
      return [
        t`In Chrome, open chrome://extensions`,
        t`Turn on Developer mode, top right`,
        t`Choose Load unpacked, then pick the Sylo extension folder you were given`,
      ];
    },
    /** When this Mac's app keeps the folder itself: it is named once here, and the third step points at it. */
    get stepsHere() {
      return [t`In Chrome, open chrome://extensions`, t`Turn on Developer mode, top right`, t`Choose Load unpacked, then pick the folder below`];
    },
    get folder() {
      return t`This folder stays up to date by itself. You only add it once.`;
    },
    get copyFolder() {
      return t`Copy folder path`;
    },
    get go() {
      return t`I added it`;
    },
  },
  waiting: {
    get title() {
      return t`Now connect it`;
    },
    get lede() {
      return t`Sylo in Chrome asks by itself. Approve it here when it does.`;
    },
    /** The Mac found Sylo in Chrome: it only needs Chrome open. */
    found: {
      get title() {
        return t`Sylo is in your Chrome`;
      },
      get lede() {
        return t`Open Chrome. Sylo asks to connect, and you approve it here.`;
      },
    },
    /** Where Chrome shows a code instead of asking: the code is the way, so it leads. */
    code: {
      get title() {
        return t`Now connect it`;
      },
      get lede() {
        return t`Click the Sylo icon in Chrome and type the code it shows here.`;
      },
    },
    steps: {
      get add() {
        return t`Add Sylo in the Chrome Web Store`;
      },
      get added() {
        return t`Added to Chrome`;
      },
      get open() {
        return t`Open Chrome and let Sylo ask`;
      },
      get openSub() {
        return t`If Chrome is open already, it asks in a moment.`;
      },
      get approve() {
        return t`Approve it here`;
      },
      get approveSub() {
        return t`Once, on this computer.`;
      },
      /** Where Chrome shows a code instead of asking. */
      get click() {
        return t`Click the Sylo icon in Chrome`;
      },
      get type() {
        return t`Type the code it shows here`;
      },
    },
    get phone() {
      return t`If it doesn't ask, click the Sylo icon in Chrome.`;
    },
    get wait() {
      return t`Waiting for Chrome…`;
    },
    get notYet() {
      return t`I haven't added it yet`;
    },
  },
  /** Chrome showed a code instead of asking: it is typed here, never scanned on the same computer. */
  code: {
    get ask() {
      return t`Chrome shows a code instead?`;
    },
    get line() {
      return t`Click the Sylo icon in Chrome and type the code it shows. Don't scan it on this computer.`;
    },
    get go() {
      return t`Check the code`;
    },
    get hide() {
      return t`Hide`;
    },
  },
  away: {
    get title() {
      return t`Chrome isn't connected right now`;
    },
    line: (name: string) => t`Open Chrome with Sylo turned on. ${name} reconnects by itself.`,
  },
  connected: {
    get title() {
      return t`Connected`;
    },
    line: (computer: string) => t`${computer} is connected. Your Sylo can use it when you ask.`,
    get bar() {
      return t`Chrome shows a bar at the top while Sylo works. That's expected.`;
    },
    get done() {
      return t`Done`;
    },
  },
  /**
   * A Chrome of the account is connected, but on another computer: this one is still to set up, and this one quiet line says where the
   * connected one is, in that computer's own name.
   */
  elsewhere: (name: string | undefined) => {
    const where = name ?? t`another computer`;
    return t`Connected on ${where}`;
  },
  /** Not Sylo in Chrome's code: a new phone's, or a web login's. */
  foreign: {
    get line() {
      return t`That code isn't from Sylo in Chrome. Click the Sylo icon in Chrome for its code.`;
    },
    get retry() {
      return t`Try again`;
    },
  },
  get checking() {
    return t`Checking the code…`;
  },
  get close() {
    return t`Close`;
  },
  get signIn() {
    return t`This computer isn't signed in to your account yet. Sign in, then come back here.`;
  },
  /** Settings, one line under the card's name for each stage. */
  card: {
    get noChrome() {
      return t`Chrome isn't on this computer`;
    },
    get add() {
      return t`Not added yet`;
    },
    get waiting() {
      return t`Added, waiting for Chrome to ask`;
    },
    get away() {
      return t`Not connected right now`;
    },
    get connected() {
      return t`Connected`;
    },
  },
  /** The card's buttons in Settings. */
  action: {
    get get() {
      return t`Get Chrome…`;
    },
    get add() {
      return t`Add to Chrome…`;
    },
    get connect() {
      return t`Connect…`;
    },
    get manage() {
      return t`Details`;
    },
  },
};

/** Every sentence above, for the copy lint's test. */
export function allWords(): string[] {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === "string") out.push(v);
    else if (typeof v === "function") out.push(String((v as (s: string) => string)("Dex")));
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(CHROME);
  return out;
}
