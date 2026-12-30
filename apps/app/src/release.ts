/**
 * What this build has: one table of booleans, hidden at its entry points (a route, a tab, a row, a segment, the render of a card), so a feature
 * that is not ready is turned off by flipping ONE line here and never by deleting its screen.
 *
 *   import { RELEASE } from '@/release';
 *   if (RELEASE.yourSylo.ownAvatar) …         // an entry point
 *
 * Rules:
 * - Hide at the ENTRY (route, tab table, settings tab table, Your Sylo segment, onboarding flow, the render of a card), never by deleting the
 *   screen behind it.
 * - A feature is hidden everywhere it can be reached: its row, its route (hidden routes redirect), the words that point at it, and any claim
 *   that only it makes true ("sealed", "your keys", "encrypted").
 * - Dev-only routes (`/lab`, `?state=` dev launches) stay `__DEV__`-gated; they are not a release surface.
 */

import { extensionStoreId } from "@sylo/protocol/extension-store";
import type { HostFacts } from "./core/desktop/home-facts";
import { rememberedProfile } from "./core/diagnostics/local-store";
import { ownServerOn } from "./core/server/switch";
import { runsInStoreBuild } from "./features/hub/store-now";

/**
 * The environments whose builds link a Mac: production's edge takes one that proves itself, so its builds show what staging's do. A build
 * for any environment not named here has no Computer use at all: a new environment starts without it.
 */
const COMPUTER_USE_ENVS: readonly string[] = ["", "local", "staging", "production"];

/** The environments whose builds ship Music: the lab mode that runs it is staging's and a local one's, and production refuses it in code, so its build has none. */
const MUSIC_ENVS: readonly string[] = ["", "local", "staging"];

/** The environments whose builds connect any app of the Composio catalogue: the lab mode that offers it is staging's and a local one's, and production refuses it, so its build has none. */
const CATALOGUE_CONNECT_ENVS: readonly string[] = ["", "local", "staging"];

/**
 * The environments whose edge and download page carry a Sylo that lives on a person's computer (the runtime, the relay to it, the signed
 * desktop build). Production offers it as staging does; a build for any environment not named here never offers it.
 */
const COMPUTER_HOME_ENVS: readonly string[] = ["", "local", "staging", "production"];

/** The environments whose builds carry a Hub seed (features/hub/seeds.ts): each reads its own, signed by its own key (apps/hub/SIGNING.md). */
const HUB_ENVS: readonly string[] = ["local", "staging", "production"];

/** The environments whose builds carry what is there only to test with: never production, and never a build that names no environment. */
const TESTING_ENVS: readonly string[] = ["local", "staging"];

/**
 * The environments whose phone builds link to the web billing (core/billing/web-link/gate.ts writes the same out in full, so production's bundle
 * carries none of it): production's joins once web billing is live there.
 */
const WEB_LINK_ENVS: readonly string[] = ["local", "staging"];

/**
 * Chats in the desktop app's window (`RELEASE.chatsDesktop`): on in a staging build that has chats (the dev environments' among them, which build as
 * staging), and in a local build that has them and asks with EXPO_PUBLIC_SYLO_CHATS_DESKTOP=on, as `callsMode` lets a build ask; off in every other
 * build, production's, store review's and one that names no environment included. Pure.
 */
export function chatsDesktopOn(chats: boolean, environment: string, asked: string | undefined): boolean {
  return chats && (environment === "staging" || (environment === "local" && asked === "on"));
}

/**
 * Chats in a browser (`RELEASE.chatsWeb`; the chats spec, rule 55): on in a staging build that has chats (the dev environments' among them), and in a
 * local build that has them and asks with EXPO_PUBLIC_SYLO_CHATS_WEB=on; off in every other build, production's, store review's and one that names no
 * environment included, whatever they ask. Pure.
 */
export function chatsWebOn(chats: boolean, environment: string, asked: string | undefined): boolean {
  return chats && (environment === "staging" || (environment === "local" && asked === "on"));
}

/** Phone calls' release state (`RELEASE.calls`): live where a local or staging build asks for it, else coming soon. Pure. */
export function callsMode(environment: string, asked: string | undefined): "soon" | "on" {
  return asked === "on" && TESTING_ENVS.includes(environment === "" ? "local" : environment) ? "on" : "soon";
}

/**
 * A build for a store (eas.json sets it in the testflight, play and review profiles). It differs from every other build in two platform rules only, and in no
 * behaviour: what Plan & Sparks sells and lists (`store`, read with the platform by core/billing/plan-surface.ts) and, on Android, no photo roll (the
 * permission is not declared, `libraryRollAvailable`). An over-the-air update is made with the marker of the store build it is for; for one without it,
 * `runsInStoreBuild()` (features/hub/store-now.ts) reads what the install's own bundle said on an earlier launch.
 */
// asked first, whatever the marker says: it is what writes down, on a launch of the build's own bundle, that this install is a store build, for an update that has no marker
const REMEMBERED_STORE_BUILD = runsInStoreBuild();
export const STORE_BUILD: boolean = process.env.EXPO_PUBLIC_SYLO_STORE === "1" || REMEMBERED_STORE_BUILD;

/**
 * Whether this JavaScript is for store review (eas.json's `review` profile): scripts/eas-ship.sh names the profile in a review build's own bundle,
 * and in every update it publishes for the review channel, the only channel review builds follow. A bundle that names none (an update published
 * some other way) goes by the profile an earlier launch of this install's own bundle kept (core/diagnostics/start.ts), so an unmarked update on a
 * review build still keeps chats out.
 */
function forStoreReview(): boolean {
  const profile = process.env.EXPO_PUBLIC_SYLO_BUILD_PROFILE;
  return profile === undefined ? rememberedProfile()?.profile === "review" : profile === "review";
}

/** `RELEASE.chats`, read once: `chatsDesktop` and `chatsWeb` need it. */
const CHATS: boolean = TESTING_ENVS.includes(process.env.EXPO_PUBLIC_SYLO_ENV ?? "") && !forStoreReview();

export const RELEASE = {
  /**
   * Uncensored mode (client protocol rules 1135 to 1142): its click-through, its Settings switch and the choice in a new side chat. On in staging and local builds that are not
   * store builds; compiled out of every other build, so an iOS or Play bundle carries no control, string or route for it (the edge refuses its frames from them as well).
   */
  uncensored: TESTING_ENVS.includes(process.env.EXPO_PUBLIC_SYLO_ENV ?? ""),

  /**
   * The Library's pages (/library, /library/<id>) open although the Library is not a tab: the iOS system bar holds five, so the way in is the
   * Storage row on the Plan screen, the chat drawer's Library row and the "Saved to your Library" line under a download (features/library).
   */
  libraryRoute: true,

  /**
   * The Hub (route /hub, features/hub): shelves of souls and, as they are ready, skills and apps. Manage apps and the sidebar show their Hub row only
   * while this is on, so no entry points at a page that is not there (features/apps/hub.ts). On in the builds that carry a Hub seed (staging, local and
   * production) that are not store builds.
   */
  hub: HUB_ENVS.includes(process.env.EXPO_PUBLIC_SYLO_ENV ?? ""),

  /**
   * Pod apps, skills and souls (the bundle standard): apps your Sylo makes or the person installs, in the nav and Manage apps. On in staging and local builds that are
   * not store builds (EXPO_PUBLIC_POD_BUNDLES=0 turns it off there); compiled out of every other build. Also shown only once the edge's `bundles` frame offers them.
   */
  podBundles: TESTING_ENVS.includes(process.env.EXPO_PUBLIC_SYLO_ENV ?? "") && process.env.EXPO_PUBLIC_POD_BUNDLES !== "0",

  /**
   * "Remove and lock out" (core/rotation): giving the account a new root key from a phone, the one-time step that puts recovery words on
   * record, and the head that records them when words are saved. A failure here can cost a person their account, and no rotation has run
   * on a real phone yet, so it is on only in staging and local builds that are not store builds, until a pass on real iOS and Android
   * devices. Off, none of the three is offered and words save as they did before. What defends an account stays on in every build,
   * whatever this says: reading a rotation on the chain, the signed-out screen and its erase, finishing a rotation whose new key the phone
   * already keeps, and the guards on that key.
   *
   * Before it is on in production, where chats are open there or have been: the build must make the next talk card at a lock-out (`talkKeys`) and
   * put it into every chat the person has. Until something does both, a lock-out leaves their chats waiting with no device that can end it.
   */
  lockOut: TESTING_ENVS.includes(process.env.EXPO_PUBLIC_SYLO_ENV ?? ""),

  /**
   * "Remove and lock out" on the computer that hosts the person's Sylo (client protocol change `rotation-at-home`): the desktop app there
   * makes the rotation as a phone does (Touch ID or the recovery words on a Mac, the words alone on a PC) and signs its handoff, and
   * elsewhere on such an account the words send the person to that computer by name. Needs `lockOut`, and on the computer an agent that
   * says its keeper follows the rotation (home_status's `carries`): a keeper without it would take the rotation for its removal and wipe
   * the person's Sylo. No rotation has run on a real computer yet, so it is on only in staging and local builds, and off in production.
   * Off, a computer starts none and the words say only the move back to the cloud, as before.
   */
  lockOutAtHome: TESTING_ENVS.includes(process.env.EXPO_PUBLIC_SYLO_ENV ?? ""),

  /**
   * The person record (core/people/own-line.ts; multiplayer phase 0): this account's card and line, which another person's Sylo seals to
   * and checks. On, a phone adds a `peers` epoch, publishes the first statement and the card, makes every head that changes who may hand
   * the account on together with its line statement, and signs a short sub-intent that names `peers` when your Sylo asks. Off, the app
   * publishes no card and no line, names no `peers` scope, and every request it makes is the one it made before. On only where
   * `lockOut` is: a rotation is what makes these keys safe to hand out, and neither has run on a real phone yet. What defends an account
   * stays on in every build: a served line is checked before anything is signed on it, a head its account's line would need is never
   * sent on alone, and a core too old for a head that lists `peers` says to update.
   */
  peers: TESTING_ENVS.includes(process.env.EXPO_PUBLIC_SYLO_ENV ?? ""),

  /**
   * The account's own talk keys (core/people/talk-keys.ts): what other people's chats with this person are sealed to, and what the person's messages are
   * signed with. On, a phone makes them at its start and at a lock-out and publishes their card, with nothing asked and nothing shown, and a full device
   * notes where its pins of a contact stand. Off, no epoch, record or card is made. On only where `peers` is, whose line a card needs. Never on in
   * production while it holds no chats: its backend refuses every card there.
   */
  talkKeys: TESTING_ENVS.includes(process.env.EXPO_PUBLIC_SYLO_ENV ?? ""),

  /**
   * Chats between two people (core/chats, features/people-chats; multiplayer phase 3). On in staging and local builds, where the team tries them
   * between its own accounts: a phone makes and keeps the chats, the list and the alerts, behind the talk keys it needs. On only where `talkKeys`
   * is, so never in production, whose backend refuses every talk card and every chat's evidence, and whose edge refuses every chat's object in code.
   * Off, nothing of chats is drawn, made or asked, and nothing the app finds of the talk keys is said anywhere. A browser never has chats, whatever this
   * says, and the desktop app's window has them only where `chatsDesktop` is on too (`chatsHere`). On, a full device also gives the browsers the person pairs
   * their chats (core/people/talk-wraps.ts: the pairing sheet's line, the talk wraps, the card's turn when one leaves, Devices' "Take back chats"), which a
   * browser opens only behind a switch of its own (`chatsWeb`).
   *
   * Off in a build for store review (eas.json's `review` profile, which takes staging's environment): that build goes to Apple and Google, and from
   * there may reach the public, before the steps below are done. The team's TestFlight and Play builds have chats.
   *
   * Before it is on in production: a checker on the phone or Apple's word that contacts-only chats need none (design section 9), production push
   * keys, a named person who answers reports, the Terms and privacy lines, an independent security review, and a lock-out proven on a real phone.
   */
  chats: CHATS,

  /**
   * Chats between people in the desktop app's window (chats spec, rule 54; multiplayer phase 3, PR 14): the store in the app's own data folder, the
   * window's sockets and requests, and a lock-out at the home that puts its card into the chats. Needs `chats`. On in staging builds, where the team tries
   * them between its own accounts (docs/ops/chats-run.md, "Desktop and browser chats on staging"), and in a local build that asks for it with
   * EXPO_PUBLIC_SYLO_CHATS_DESKTOP=on; off in production's, store review's and one that names no environment. Programs the device host runs on a Mac can't
   * take a picture of the screen on macOS 26 and later alone (the device-host spec, rule 104 (vii); PR 14e), so on a Mac the window has them only from
   * macOS 26, whatever this says (`chatsDesktopHolds`, read with the app's facts where the session makes the chats); Windows and Linux, whose hosts run
   * no program, go by this alone. Off, the window makes no chats and asks the device nothing for them, as before.
   */
  chatsDesktop: chatsDesktopOn(CHATS, process.env.EXPO_PUBLIC_SYLO_ENV ?? "", process.env.EXPO_PUBLIC_SYLO_CHATS_DESKTOP),

  /**
   * Chats between people in a browser (the chats spec, rule 55; multiplayer phase 3, PR 15h): a web device the person gave its chats at pairing reads and
   * writes in them, its keys in its key page (core/chats/web-chats.ts), its store in the app origin's IndexedDB, sealed by the key page. Needs `chats`.
   * On in staging builds, where the team tries them with a real browser and a real phone (docs/ops/chats-run.md), and in a local build that asks for it
   * with EXPO_PUBLIC_SYLO_CHATS_WEB=on; off in production's, store review's and one that names no environment. A browser's chats also need the key page's
   * chat ops (a signed release from PR 15g on): with an older page they say they need an update. Off, a browser makes no chats and asks its key page
   * nothing for them, as before.
   */
  chatsWeb: chatsWebOn(CHATS, process.env.EXPO_PUBLIC_SYLO_ENV ?? "", process.env.EXPO_PUBLIC_SYLO_CHATS_WEB),

  /**
   * Linking two people (core/people/people.ts; multiplayer phase 1, the people spec's rules 50 to 60): invites, joining, completing a link,
   * contact cards, labels, removal, blocking and Stop all sharing. On where `peers` is, since every link signs a pin over the person record
   * that switch publishes: staging and local builds alone. Off, nothing is made and no route is called, and a production build does nothing
   * here (its backend also names no multiplayer terms version, which refuses every invite route).
   */
  people: TESTING_ENVS.includes(process.env.EXPO_PUBLIC_SYLO_ENV ?? ""),

  /**
   * The tab table (nav/tabs.ts). One tab = no tab bar, no sidebar, on any platform; two or more = a bar (nav/tab-table.ts). The bar is Chat, Feed,
   * Ideas, Tasks (things) and Mepedia; Today and Library keep their code and are out of it (documents open from their cards in Chat).
   */
  tabs: {
    chat: true,
    /** Feed: the posts your Sylo finds and writes for you each day, as one stream (features/feed, on the chat's feed). */
    feed: true,
    /** Ideas: what your Sylo could do for you, as a short list of offers to take up or turn down (features/ideas). Takes Today's place in the bar. */
    ideas: true,
    /** Today: your day on one page, by the clock: what needs you, what your Sylo is doing now, what's next today and what it did (features/today, on the chat's runs, cards, routines, receipts and stickers). Out of the bar while Ideas takes its place; its code stays. */
    today: false,
    /** Things: what your Sylo is working on in the background, with Stop and Reply to it (features/things, on the chat's runs). */
    things: true,
    library: false,
    /** Mepedia: the notes your Sylo keeps about you, to read, add to, correct, forget and export (features/mepedia/noted, on the chat's notes). */
    mepedia: true,
  },

  /**
   * The apps this build ships (apps spec, rules 2 and 3; src/apps/registry.ts): one flag for each, read when the app is built. An app whose flag is off
   * is compiled out of the build, its registry entry with it, and shows nowhere. The built-in apps are in every build. Remote runs on the person's Mac, so
   * only the builds that may link a Mac carry it (rule 14): a build for an environment that links none has none.
   */
  apps: {
    chat: true,
    tasks: true,
    feed: true,
    ideas: true,
    mepedia: true,
    library: true,
    remote: COMPUTER_USE_ENVS.includes(process.env.EXPO_PUBLIC_SYLO_ENV ?? ""),
    /** Music: the person's own songs, playlists and the songs your Sylo makes (src/apps/music). Staging and local builds only, never a store build. */
    music: MUSIC_ENVS.includes(process.env.EXPO_PUBLIC_SYLO_ENV ?? ""),
  },

  /** Mepedia's own pages beside the list of notes. */
  mepedia: {
    /**
     * What Sylo keeps: whether your Sylo adds notes at all, whether Chat says when it does, and the topics it leaves out, as one setting
     * your Sylo keeps for every device (features/mepedia/keeping, on the chat's keeping frames). Its row at the foot of the list and
     * its part of Memory (/mepedia/memory).
     */
    keeping: true,
  },

  /**
   * The required path (state/onboarding.ts ONBOARDING_STEPS): sign in, hatch the egg, make it yours, Chat. Nothing else stands between a
   * new person and the conversation: connecting email and bringing their memories in are your Sylo's first messages, and the rest live
   * where they are kept (Settings, Tasks). A step's flag turns its screen back on, wherever its route stays. There is no page of agreeing:
   * signing in is the agreement ("By continuing, you agree to the Terms and Privacy Policy" under the sign-in's Continue), recorded on the
   * device with the terms version when the code is verified (state/onboarding.ts `recordConsent`).
   */
  onboarding: {
    /** Pod key + passkey: the forge and its receipt. The device is made at sign-in either way. */
    keys: false,
    /** The Emergency Kit. */
    kit: false,
    /** Connect email, as a page: it is a card in Chat now. */
    connect: false,
    /** How much Sylo does on its own, as a step: Settings → Autonomy keeps it. */
    autonomy: false,
    /** The recovery words, offered once after sign-in where the account has none yet (src/core/recovery): they stay in Settings. */
    recoveryWords: false,
    /**
     * Where your Sylo lives, asked before the egg: on your computer or in the cloud (features/onboarding/where). "soon": asked, with the
     * computer as Coming soon (its card opens a sheet saying so) and the cloud the only way on. "on": the computer's setup too, but only in a
     * build whose environment offers computers (`computerHomes`); anywhere else it stays Coming soon. Then every device may set up another
     * computer, and only a Mac or PC that can hold your Sylo itself (`computerHomeAvailable`) is offered This computer. "off": not asked.
     * Where it is "on", Pod's move to a computer opens the same setup once the walk is over (where/go.ts `moveFromSettings`).
     */
    where: "on" as "off" | "soon" | "on",
    /**
     * The same question in the desktop app's window on a PC, which takes it instead of `where`; phones, the web and a Mac's window don't.
     * "on" there, as a PC's release build carries the runtime and the home's bundle.
     */
    wherePc: "on" as "off" | "soon" | "on",
    /**
     * The same question in the desktop app's window on a Mac, which takes it instead of `where`; phones, the web and a PC's window don't.
     * "on" there, as a Mac's release build carries the runtime and the home's bundle too.
     */
    whereMac: "on" as "off" | "soon" | "on",
  },

  /** What a turn may show. */
  chat: {
    /**
     * The approval card: the sample chat's approval turns show on it. A real approval from your Sylo always shows, docked above the composer
     * (features/chat/approval/ApprovalDock), whatever this says: it is never hidden.
     */
    approvals: true,
    /** The routine card above the composer: your Sylo asks to do something on a schedule, and you sign it there (features/routines). */
    routineCards: true,
    /** The live browser card and its full screen. */
    browser: true,
    /** Reactions: yours on Sylo's messages (the hold menu's bar, the chip on its bubble; kept by your Sylo) and Sylo's chip on yours. */
    reactions: true,
    /**
     * The receipt under a reply for what your Sylo noted, changed or forgot in it, with Remove, Undo and Put back (features/chat/noted,
     * on the chat's notes).
     */
    memoryReceipts: true,
    /** The presence accessory (a status pill: Undo, Needs you, Working, News, Sealed, Offline; nothing while idle) outside Chat. Chat itself never shows it. */
    accessory: true,
    /** A list of separate conversations, and New chat: replaced by side chats (one conversation, in threads). */
    history: false,
    /**
     * Side chats: the sidebar (≡ in Chat's header) with Main chat, the tabs and your side threads, search
     * and compose; a side thread's ⋯ menu (rename, pin, archive, delete). Your Sylo is one conversation and
     * these are its threads, to keep things organized (client protocol, rules 53 to 56).
     */
    sideChats: true,
  },

  /** Your Sylo (the page Sylo opens): Journal, Achievements, Computer, Routines and Customize. */
  yourSylo: {
    /**
     * Achievements: what you and your Sylo have done together, collected in a book (features/stickers). Locked stickers only from what your
     * Sylo offers. The book is live (client protocol 1.19): the tab shows only once it has reached this device, so a Sylo older than the book
     * shows none.
     */
    stickers: true,
    /** Computer: where you'll watch your Sylo use the web and take over; a placeholder until the cloud browser lands. */
    computer: true,
    /** What your Sylo does at set times: each routine's state and next time, with pause, resume and stop (the routines core's hooks). */
    routines: true,
    /** Customize: your Sylo's name and its look, the one place either is chosen after the first run. */
    customize: true,
    /** "Create your own" among Customize's avatars: your Sylo makes a face of your own in Chat. Off until it can. */
    ownAvatar: false,
  },

  /** Settings' tabs and General's rows. */
  settings: {
    /** Connectors: connecting, listing and disconnecting the person's accounts (Gmail), on the connect core (src/core/connect). */
    connectors: true,
    /** Connect on every app of the Composio catalogue (Settings, Apps; the connectors spec, rules 132 to 141). Staging and local builds only, never a production or store build. */
    catalogueConnect: CATALOGUE_CONNECT_ENVS.includes(process.env.EXPO_PUBLIC_SYLO_ENV ?? ""),
    /** Messaging channels (Settings): a prototype with a Connect that connects nothing, so no build shows it. */
    messaging: false,
    /** Personal Info: the page of typed, labelled emails, phones, addresses and ids (Settings → Vault). */
    details: true,
    /** Logins: the saved logins page. Kept because Mepedia's import reads it (features/mepedia/ImportScreen). */
    logins: true,
    /**
     * Custom connectors: the group under Connectors' Connected tab, its add sheet and its detail (features/settings/custom). The lab mode that runs them is
     * staging's and a local one's and production refuses it in code, so a production or store build has none.
     */
    customConnectors: MUSIC_ENVS.includes(process.env.EXPO_PUBLIC_SYLO_ENV ?? ""),
    /** Connectors' Calendar row: "Coming soon" until a provider serves calendars. */
    calendarSoon: true,
    /**
     * Data controls' rows over Mepedia: Memory settings (the one page that holds what your Sylo keeps, the facts' export and Forget
     * everything) and Import memory (features/settings/data, on Mepedia's own source and pages). They show only in a build that has the
     * Mepedia tab, and each only where Mepedia's own page for it is drawn.
     */
    dataNotes: true,
    /**
     * Data controls' "Download your data": the whole account as one file, assembled and opened on this device (src/core/export,
     * features/settings/data/live-download); the samples' own file in the sample-data build.
     */
    dataDownload: true,
    /** General's Recovery words: make new ones, which replace the old (src/core/recovery). */
    recoveryWords: true,
    /** Report an issue's "include logs and diagnostics" toggle. Off until the backend takes logs: it takes words and one screenshot only. */
    reportDiagnostics: false,
    /** General's Unlock Log: every time the person's data was opened, checked on this device (src/core/unlock-log). */
    unlockLog: true,
    /**
     * Phone calls' "Numbers Sylo may call": the person's own list of up to five numbers, each added with their label and their word that whoever
     * answers agreed to calls from Sylo, an AI (features/settings/AllowedNumbers, client protocol rules 919 to 921). A testing aid that may go before
     * launch: only local and staging builds show it, and only local and staging edges honour the list.
     */
    callAllowedNumbers: TESTING_ENVS.includes(process.env.EXPO_PUBLIC_SYLO_ENV ?? ""),
    /**
     * Settings → Autonomy's picker: the vertical slider (features/settings/autonomy-slider), or false for the radio list
     * (features/settings/AutonomyList), kept as it was. Both send the same change with the same radios; JS only, so flipping it ships in an update.
     */
    autonomySlider: true,
  },

  /**
   * A server of the person's own: behind a hidden gesture on the sign-in screen they type its address, compare its fingerprint and pin it
   * (core/server). The list is core/server/switch.ts's, read at the app's entry before this module loads. Off in every build until it is
   * listed; a build that lists it still offers the entry only where the device's crypto core has the operations the check runs on.
   */
  ownServer: ownServerOn(process.env.EXPO_PUBLIC_SYLO_ENV),

  /**
   * Computer use: your Sylo working in the apps on this Mac. Its setup and Settings tab show only in the desktop app's window, on a Mac
   * whose native host says it has hands (features/hands). Off in a build for an environment that links no Mac.
   */
  computerUse: COMPUTER_USE_ENVS.includes(process.env.EXPO_PUBLIC_SYLO_ENV ?? ""),

  /**
   * Your Mac on the phone (features/yourmac): each Mac linked to your Sylo listed in Settings' Devices, with Pause, Stop while it acts and Remove on its page,
   * and the banner that tells every device of a newly linked Mac. On wherever Computer use is, production's builds included.
   */
  yourMac: COMPUTER_USE_ENVS.includes(process.env.EXPO_PUBLIC_SYLO_ENV ?? ""),

  /**
   * Whether this build offers a Sylo that lives on a computer at all (COMPUTER_HOME_ENVS): the environment, not this device. Whether this
   * device can hold it itself is `computerHomeAvailable`'s. Nothing is asked unless `onboarding.where` (a PC's window: `wherePc`; a Mac's: `whereMac`) is "on".
   */
  computerHomes: COMPUTER_HOME_ENVS.includes(process.env.EXPO_PUBLIC_SYLO_ENV ?? ""),

  /**
   * Sylo in your own Chrome (apps/extension): the desktop app's setup step and Settings card that add the extension and show it connected
   * (features/chrome). On wherever Computer use is and the environment has a Web Store item of its own to add: an item's build pairs with
   * one environment, so a build for an environment with none has no step that could only dead-end.
   */
  /** Slack (Settings → Slack, the Slack gateway): link Slack, add Sylo to a workspace, and start Code from Slack. Staging and local builds while it is built; never a store build. */
  slack: TESTING_ENVS.includes(process.env.EXPO_PUBLIC_SYLO_ENV ?? "local"),
  chromeExtension: COMPUTER_USE_ENVS.includes(process.env.EXPO_PUBLIC_SYLO_ENV ?? "") && extensionStoreId(process.env.EXPO_PUBLIC_SYLO_ENV) !== undefined,

  /**
   * What a build may sell and link to; core/billing/plan-surface.ts reads it with the platform and what the backend says is open:
   * - build: a store build (TestFlight, Play, review, production's). An iPhone sells only through Apple, whatever the build; an Android store build
   *   sells nothing in the app and lists plans only where `webLink` is on.
   * - webLink: the way to the web billing in the system browser from a phone (WEB_LINK_ENVS): Android's button per plan, the iPhone's rows on the
   *   US storefront. Staging's and local builds, store builds included; production's has none of it.
   */
  store: {
    build: STORE_BUILD,
    webLink: WEB_LINK_ENVS.includes(process.env.EXPO_PUBLIC_SYLO_ENV ?? ""),
  },

  /**
   * Phone calls while they are tested. "soon": every way in (Settings' Phone calls row and tab, Autonomy's calls without asking) is greyed out, and a
   * tap opens the one Coming soon sheet (features/calls/CallsSoonSheet); an account the edge offers calls to (its testers: the edge syncs their call
   * settings, `CALLS` "testers" with `CALL_TEST_ACCOUNTS`) has them live on every device. "on": live for everyone. A local or staging build's EXPO_PUBLIC_SYLO_CALLS=on makes it "on", for the signed-out `?calls=` states and the mock web.
   */
  calls: callsMode(process.env.EXPO_PUBLIC_SYLO_ENV ?? "", process.env.EXPO_PUBLIC_SYLO_CALLS),

  /**
   * How the creatures are drawn: "filmed" clips and stills (presence/media), or "drawn" by the rig in code (presence/rig) everywhere. A
   * species or state the filmed set doesn't have yet is drawn either way. A dev build's EXPO_PUBLIC_SYLO_CREATURE_ART, and the lab, override it.
   */
  creatureArt: "filmed" as "filmed" | "drawn",

  /**
   * What a filmed creature sits on: "clear" (its own cut-out, transparent, with a soft shadow under it, so any screen, colour or sky shows
   * behind it) or "pill" (the light or dark pill its clips were first composited on). One line to go back. A dev build's
   * EXPO_PUBLIC_SYLO_CREATURE_MEDIA, and the lab, override it.
   */
  creatureMedia: "clear" as "clear" | "pill",
} as const;

/** The oldest macOS that holds your Sylo (apps/desktop/src-tauri/src/home/hosting.rs). */
export const COMPUTER_HOME_MIN_MACOS = 14;

/** The oldest Windows that holds your Sylo, by its build number: Windows 11's first, provisionally, as apps/desktop/src-tauri/src/home/hosting.rs has it. */
export const COMPUTER_HOME_MIN_WINDOWS = 22_000;

/**
 * Whether this computer can hold your Sylo itself (where/host.ts `computerHome.holdsHere`), so This computer is offered: only the desktop
 * app, on macOS 14 or later or a new enough Windows, whose keys are made in the Secure Enclave or the TPM (never in software: an always-on computer holding
 * everything keeps its root key in hardware), in a release channel's build that carries the runtime and its backend, or on Windows a developer's that stands in
 * for one. `facts` are the app's own (core/desktop/home-facts.ts); without them (a phone, a browser, Linux), only another computer is offered.
 */
export function computerHomeAvailable(facts: HostFacts | undefined): boolean {
  if (facts === undefined || !facts.hardware || !facts.channel) {
    return false;
  }
  return facts.mac ? facts.macos >= COMPUTER_HOME_MIN_MACOS : (facts.windows ?? 0) >= COMPUTER_HOME_MIN_WINDOWS;
}

/**
 * The oldest macOS whose desktop app may have chats in its window: the first on which the programs the Mac host runs under its sandbox can't take a picture
 * of the screen (the device-host spec, rule 104 (vii); PR 14e, measured on 26.5.1). macOS 14 and 15 are not measured.
 */
export const CHATS_DESKTOP_MIN_MACOS = 26;

/**
 * What macOS 26 and later tell a program built with an SDK from before 26, as Big Sur told one 10.16: no macOS 16 to 25 was ever released, so a 16 is a
 * 26 or later.
 */
const MACOS_26_TO_AN_OLDER_SDK = 16;

/**
 * Whether this computer may have chats in the desktop app's window, beside the build's `RELEASE.chatsDesktop` (the chats spec, rule 54): on a Mac only from
 * macOS 26, as rule 104 (vii) holds there alone; on Windows and Linux whatever their version, as their hosts run no program (`code_exec` is listed by the
 * Mac's host alone). With no facts (the app gave none, or none that read), never. `facts` are the app's own (core/desktop/home-facts.ts). Pure.
 */
export function chatsDesktopHolds(facts: HostFacts | undefined): boolean {
  if (facts === undefined) {
    return false;
  }
  return !facts.mac || facts.macos >= CHATS_DESKTOP_MIN_MACOS || facts.macos === MACOS_26_TO_AN_OLDER_SDK;
}

/** Names of the tabs that are in this build, in table order. */
export type ReleaseTabId = keyof typeof RELEASE.tabs;
