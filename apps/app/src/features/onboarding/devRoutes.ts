/** The connect step's headless states for the lab's route list (src/dev/lab/sections.tsx spreads these into ROUTES). */
export const CONNECT_ROUTES: { href: string; label: string }[] = [
  { href: "/connect", label: "O9 Connect · email: what Sylo can do with it, Gmail and Outlook, Not now" },
  { href: "/connect?state=connecting", label: "O9 Connect · connecting (the pod finishing the sign-in)" },
  { href: "/connect?state=connected", label: "O9 Connect · Gmail connected, Continue" },
  { href: "/connect?state=cancelled", label: "O9 Connect · the sign-in closed: nothing was connected" },
  { href: "/connect?state=failed", label: "O9 Connect · the sign-in failed: try again" },
  { href: "/connect?state=skipped", label: "O9 Connect · back after Not now" },
  { href: "/connect?state=sheet", label: "O9 Connect · the sign-in stand-in (Gmail), a form sheet" },
  { href: "/connect?state=sheet&provider=outlook", label: "O9 Connect · the sign-in stand-in (Outlook)" },
  { href: "/connect?autoplay=gmail", label: "O9 Connect · autoplay: Gmail through the sheet, connecting, connected" },
  { href: "/connect?autoplay=cancel", label: "O9 Connect · autoplay: the sheet cancelled" },
  { href: "/connect?autoplay=fail", label: "O9 Connect · autoplay: the sign-in fails" },
  { href: "/connect?autoplay=1", label: "O9 Connect · autoplay: connects Gmail, then Continue (carries the whole flow)" },
];

/** The egg's states for the lab's route list (features/onboarding/egg/devStates.ts). */
export const EGG_ROUTES: { href: string; label: string }[] = [
  { href: "/egg", label: "O17 Egg · there from the first frame, Hold me showing" },
  { href: "/egg?state=falling", label: "O17 Egg · falling (held mid-air; the walk's egg no longer falls)" },
  { href: "/egg?state=idle", label: "O17 Egg · idle: breathing, rocking, hopping" },
  { href: "/egg?state=hint", label: "O17 Egg · the hint (Hold me) and the lean" },
  { href: "/egg?state=crack1", label: "O17 Egg · one crack" },
  { href: "/egg?state=crack2", label: "O17 Egg · two cracks" },
  { href: "/egg?state=crack3", label: "O17 Egg · three cracks" },
  { href: "/egg?state=crack4", label: "O17 Egg · four cracks (one tap from hatching)" },
  { href: "/egg?state=holding", label: "O17 Egg · held half-way: trembling, the ring half full" },
  { href: "/egg?state=hatch", label: "O17 Egg · the hatch (held at 0.3 s: the cap in the air, the creature popping)" },
  { href: "/egg?state=hatched", label: "O17 Egg · hatched, with the greeting and Continue" },
  { href: "/egg?state=hatched&person=Hamed", label: "O17 Egg · hatched, greeting the person by name" },
  { href: "/egg?state=reduced", label: "O17 Egg · Reduce Motion (the calm twin)" },
  { href: "/egg?state=crack2&rm=1", label: "O17 Egg · Reduce Motion, two of three cracks" },
  { href: "/egg?state=hatched&rm=1", label: "O17 Egg · Reduce Motion, hatched" },
  ...(["hedgehog", "fox", "bunny", "bear", "penguin", "owl"] as const).map((sp) => ({
    href: `/egg?state=hatched&creature=${sp}`,
    label: `O17 Egg · hatched: ${sp}`,
  })),
  { href: "/egg?state=hatched&creature=star", label: "O17 Egg · hatched: a shape (star)" },
  { href: "/egg?state=crack3&creature=heart", label: "O17 Egg · a shape's egg (heart), three cracks" },
  { href: "/egg?autoplay=1", label: "O17 Egg · autoplay (falls, five taps, hatches, Continue)" },
];

/**
 * The signed-in build's designed sign-in, Emergency Kit and Join, by their dev states on the sample-data build (stand-ins, sample words:
 * features/onboarding/signin/sample.ts, kit/sample.ts, screens/(onboarding)/join.tsx).
 */
export const SIGNED_IN_LOOK_ROUTES: { href: string; label: string }[] = [
  ...(
    [
      ["email", "the address, empty (ghost, the companion peeks)"],
      ["typing", "typing an address (focus ring, the companion follows)"],
      ["invalid", "an address the backend wouldn't take"],
      ["sending", "asking for the code"],
      ["failed", "the email couldn't be sent"],
      ["again", "sent back to sign in once more"],
      ["dev-token", "the dev-token plate"],
      ["no-backend", "a build with no way to sign in"],
      ["code", "the code: six wells, the countdown"],
      ["filled", "three digits in"],
      ["wrong", "a refused code (the shake)"],
      ["right", "the seal"],
      ["resend", "Send a new code"],
      ["resending", "a new code on its way"],
      ["network", "the code couldn't be checked"],
    ] as const
  ).map(([state, label]) => ({ href: `/sign-in?state=${state}`, label: `Sign-in (email) · ${label}` })),
  ...(
    [
      ["checking", "reading the account"],
      ["sealed", "sealed"],
      ["open", "peeled, the words fogged"],
      ["shown", "Show words (sample words)"],
      ["saving", "saving"],
      ["network", "couldn't save: try again"],
      ["refused", "refused: make new words"],
      ["cannot", "this device can't make words"],
      ["device", "this phone couldn't make its device"],
      ["unreachable", "the account couldn't be read"],
    ] as const
  ).map(([state, label]) => ({ href: `/recovery-words?state=${state}`, label: `Emergency Kit (real) · ${label}` })),
  ...(
    [
      ["entry", "the words, empty"],
      ["typed", "words typed, suggestions"],
      ["wrong", "words that don't match"],
      ["busy", "joining"],
      ["no-words", "an account with no words"],
      ["cannot", "a device that can't join"],
      ["checking", "reading the account"],
    ] as const
  ).map(([state, label]) => ({ href: `/join?state=${state}`, label: `Join · ${label}` })),
  ...(
    [
      ["showing", "its code, the steps, the words quiet"],
      ["qr", "the code as a QR"],
      ["promoted", "a minute on: No other device nearby?, the words offered"],
      ["told", "the other devices were sent the join notice"],
      ["starting", "getting a code"],
      ["waiting", "approve on your other device"],
      ["joining", "connecting"],
      ["joined", "connected"],
      ["ended-wrong_account", "approved from another account: refused"],
      ["ended-expired", "a code that lapsed: Show a new code"],
      ["unavailable", "a device that can't show a code"],
    ] as const
  ).map(([state, label]) => ({ href: `/new-device?state=${state}`, label: `New device · ${label}` })),
];

/** Where your Sylo lives, while the computer is Coming soon, for the lab's route list. */
export const WHERE_ROUTES: { href: string; label: string }[] = [
  { href: "/where", label: "Where should your Sylo live? · the computer Coming soon, the cloud picked" },
  { href: "/where?state=sheet", label: "Where should your Sylo live? · the Coming soon sheet (Tell me in it keeps the answer)" },
];
