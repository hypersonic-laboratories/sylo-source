# Your Sylo on a computer: what onboarding needs from the computer's side

A new person chooses where their Sylo lives before it hatches: **on your computer** (the most private: it and its data live on a computer they
own) or **in the cloud** (the easiest: the Sylo every person has today). The app's side of that choice is built
(`apps/app/src/features/onboarding/where/`), and so is the computer's side, the runtime that holds a Sylo on a Mac or a PC. This page is the contract
between the two. Onboarding talks to the computer only through one seam, `apps/app/src/features/onboarding/where/host.ts` (`ComputerHome`), so
the runtime plugs in there and nothing else in onboarding changes.

The computer's side itself, the runtime on the Mac or PC, the relay our cloud becomes, the channel, the gateway for paid calls, backup and the
moves, and who sees what, is designed in [`home.md`](home.md), with its contracts in the [home spec](../specs/home/v1.md).

## Until the computer's side lands

`release.ts` `onboarding.where` is `"soon"`, so on phones, the web and a Mac's window the computer is shown as Coming soon and a new Sylo
lives in the cloud (`state/onboarding.ts`). The desktop app's window on a PC asks `onboarding.wherePc` instead, which is `"on"`: a PC's
release build carries the runtime and the home's bundle, and a Mac's doesn't yet. Production offers a computer as staging does (`computerHomes`); in a build for an
environment that offers none the PC's window shows Coming soon too. Nothing says a Sylo moved that didn't. The sample-data build plays the computer's side (`sampleComputerHome`), so the
whole walk can be seen and tested.

Where the step is `"on"`, two facts decide what each device is offered, never one: whether the build's environment carries a Sylo on a
computer at all (`computersOffered`, from `release.ts` `computerHomes`: local, staging and production), and whether this window can hold
it itself (`computerHome.holdsHere`, release.ts `computerHomeAvailable`, from the desktop app's own `home/facts`): the desktop app on a Mac on macOS 14
or later with its keys in the Secure Enclave, or on a PC on Windows build 22000 (Windows 11) or later with its keys in the TPM, in a release channel's
build that carries the runtime component, or a developer's build that stands in for one on staging. Phones, browsers, Linux windows and a Mac or PC that
can't hold it set up another computer, which must be a Mac or a PC; only a Mac or a PC that can hold it is asked which computer and offered This computer.
The words name that computer as its system does ("this Mac", "this PC": `core/home/copy.ts` `thisComputer`), and the setup's line says what can hold
it ("Needs a Mac with macOS 14 or later, or a PC with Windows 11 or later.", `where/words.ts` `HOLDS`).

## The walk

| Where | Pages | What decides the next page |
| --- | --- | --- |
| Every device | Where should your Sylo live? (the computer first, the cloud picked to start with) | the choice, kept on the device |
| Phone or browser | Set it up on your computer (the download link) → Waiting for your computer (it says when the computer signed in, from the join notice) → Approve your computer (scan or type its code) → Your Sylo lives on it now → your recovery words (Not now) | "I did it", kept with its time; the approved computer's name, kept once it joined; `movedIn`; the words offer answered |
| Desktop app on Linux, or a Mac or PC that can't hold it | as a phone, typing the code: never asked which | as a phone |
| Desktop app on a Mac that can hold it | Which computer? → this one: permissions (Computer use's own step, which can be set up later: holding your Sylo needs none of them) → keep it on → moving in; another one: as a phone, typing the code | the answers, kept; `takeIn` |
| Desktop app on a PC that can hold it | Which computer? → this one: keep it on → moving in (a PC asks for no permissions: Computer use and Sylo in Chrome are the Mac's, and a PC keeps no backups, so the move says nothing of them); another one: as a phone, typing the code | the answers, kept; `takeIn` |
| Then | the recovery words, offered with Not now, where a computer was chosen (`computer-words`); the egg, Make it yours, Chat, as today | |

Where a launch opens is decided from those answers (`features/onboarding/where/route.ts` `whereRoute`, then the path's `resumeRoute`), never from
a record of the last screen: a killed app reopens on the wait, saying it picked up where it left off. No code, key or device id is kept by
onboarding; a pairing code lives a minute and each page makes its own.

## What it reuses, unchanged

The computer joins the account with the app's own pairing: the computer, signed in with the same account, shows its code (Use your other
device); the phone or the desktop app scans or types it (`useApprovePairing`, the approving side), reads the pairing's own words about what is
asking and where our servers saw it, and approves with Face ID, a fingerprint or the passcode; the computer counts once the signed device list
adds it. No new crypto, frame or route: the pairing-code spec, the crypto objects and the backend API as they are.

## What the computer's side must provide

1. **A real `ComputerHome`,** replacing `noComputerHome` in signed-in builds, with `holdsHere: true` only in a window whose computer can hold
   a Sylo itself.
2. **This computer, `takeIn(onStep)`** (the desktop app): makes your Sylo's space on this computer and moves it in, reporting the four steps in
   order (`space`, `keys`, `moving`, `checking`), and resolves `{ ok: true }` only once your Sylo answers from this computer. Otherwise
   `{ ok: false, code }`: `offline`, `refused` (set up for another account, or the person said no on the computer) or `failed`. The desktop app
   does it with `home_take_in`, resumable from where it stands, and `home_status`, which says how far it got (`desktopComputerHome` in
   `where/computer.ts`; `apps/desktop/README.md` says how).
3. **Another computer, `movedIn(computer, setUpAt)`** (the device that approved it): resolves once this device's own verified chain names the
   computer it just approved as the home (the crypto objects spec's `!home`) and the relay says it is online, and for no other device. The
   pairing's name is turned into the device's id from the approval itself (the change statement this device signed names it), held in memory
   only; after a relaunch, from this device's verified device list: the one listed device with that name, added after `setUpAt` by this
   device, and none or two ask for the computer's code again (`core/pairing/joined.ts`). A head naming another device says so ("Your Sylo
   went to another device") and never "lives on" the computer approved (`anotherComputerHome` and `homeMovedIn` in `where/computer.ts`).
   While the person waits, the page asks `get_join_notice` every 20 seconds (backend API rule 154) and says when the computer signed in.
4. **Moving in is the computer's own job.** It has the account's keys once it joined; the device that approved it moves nothing and is sent no
   key for this.

## What must stay true

- No silent fallback to the cloud: a computer that is off says so (Try again), and the cloud is the person's choice ("Use the cloud instead").
- "Your Sylo lives on X now" shows only after the computer said so; "Most private" stays true only if nothing the Sylo keeps is stored off
  the computer.
- The Sylo's model calls still leave the computer; the choice's words promise where it lives and its data is kept, not where it thinks.
