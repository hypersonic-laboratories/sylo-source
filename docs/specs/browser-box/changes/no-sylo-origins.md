# The person's own Chrome: Sylo's tabs refuse the Sylo app and its key page

- **PR:** (this PR)
- **Rules:** the paragraph before rule 146 on what the extension refuses, amended in place. No new rule number, op, code or frame; no wire change,
  no box minor bump. Text only: the extension follows in its own PR (multiplayer phase 3, PR 15j), which also makes this file's cases match its
  code, with the chats spec's 1.8
- **Deep-gated:** yes (a privacy boundary: the person's chats and Vault in a browser)
- **Pillars:** 4 and 7, at the extension's guard (AGENTS.md carries the code owner's approved line, under pillar 4)

The extension drives tabs Sylo opened in the person's own Chrome, which share that Chrome profile's sign-ins and storage. A tab the person opened
is never one; the extension attaches its debugger only to Sylo's own. Up to now nothing stopped one of Sylo's tabs from loading the Sylo web app
itself, where the person's web session and, from the chats spec's 1.7, the sealed store of their chats live, or the key page that holds a web
device's keys (the crypto objects spec, rules 249 to 259 and 389 to 391).

**From this change** the extension's guard refuses, as it refuses a private name, a navigation of one of Sylo's tabs to, and a document in any frame
of such a tab from, the Sylo app's own origins and its key page's: those of the production, staging and dev deployments (`https://app.sylo.im`,
`https://keys.sylo.im`, `https://app.staging.sylo.im`, `https://keys.staging.sylo.im`, `https://app.dev.sylo.im`, `https://keys.dev.sylo.im`),
and for a build of another deployment the app and key page origins it was built for. A refused navigation leaves the tab where it was, and the
call that asked for it fails with the guard's own word `sylo_origin`, as `private_address` is said today. Every other site loads as before.

**Why, and what it is not.** Your Sylo opens the person's data only under an intent a device signed (pillar 4), and a card's answer counts only
from the person's own device (pillar 7). In the person's own Chrome profile, the Sylo app's page is the person's signed-in web session, and the
key page is one of their devices: neither is a site Sylo works on for them. This fences the extension alone. Sylo's hands on a computer can still
look at and type into a browser window the person has open on the app; the chats spec says so (What doesn't hold, from 1.7), and a fence there
is not promised here.

**What this guard is not the fence for.** Those origins' storage was already out of the extension's reach: it carries only its closed list of
commands, and none reads another origin's storage. This change keeps the extension from reading or acting in their pages, and so in their memory.

**Cases, with the extension's code:** a navigation to each of those origins refused and the tab left as it was; a frame of each refused; a
redirect to one of them refused; a tab of Sylo's the debugger has let go of while idle refused the same way by the network rules; a tab that a page
in one of Sylo's tabs opens, which the extension adopts within `ADOPT_MS`: the network rules cover it from the moment the extension hears of it, but
Chrome may already have sent its first request by then, so one of these pages can load in it for a moment. The extension then shuts the tab, or
lets go of it if the person is using it, before it reads or acts in it. A frame in a process of its own is held until the guard's gate is on in it
(`waitForDebuggerOnStart`), and so are the frames in a process of their own inside it; one of these origins is never let run. A look-alike host
(`app.sylo.im.example.com`, `sylo.im`) loads as any site.

**What it does not reach.** A tab a page in one of Sylo's tabs opens after `ADOPT_MS`, while Chrome still counts Sylo's click as the person's
(Chrome lets a page open a tab for a few seconds after a click), is the person's tab: the extension never attaches to it, reads it or acts in it,
and so never refuses what it loads either. As any web page can, a page in Sylo's tab can open the app or the key page that way, with the person's
cookies, and what it shows stays between the person and that tab.
