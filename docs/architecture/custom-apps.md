> **Superseded by [`apps-platform.md`](apps-platform.md) for scope and phases.** This document stays the reference for the sandbox and data design of class A (view apps).

# Apps your Sylo makes

- **Status:** a proposal; nothing of it is built. Its decisions to confirm are at the end.
- **Specs it would add or change:** client protocol (the app frames), commands (the `app` namespace); later crypto objects (the capability
  approval). Each is claimed in the version claims issue when it is written, not here.
- **Lanes:** app (the host, the Apps surface, the UI kit), loop (the app store in your Sylo's object, the frames, the `app` namespace), key
  (the capability approval, later)

## What it is

Your Sylo can make the person a small app: a bucket list, a reading log, a habit tracker, a packing list for a trip. The person opens it from its
card in the conversation or from an Apps surface, uses it like any app, and finds the same data on every device. Their Sylo can use it too:
"add the sushi bus to my bucket list" works from chat or voice without opening the app, because the app declared what its data is and what can
be done to it.

Your Sylo makes an app when asked ("make me something to track what I read"), changes it when asked ("add a column for who recommended it"), and
can suggest one when it sees the person keeping a list in chat.

**Goals**

- An app is useful the moment it exists, on every device the person has: phone, desktop and web.
- Its data lives in the person's own sealed store, so it syncs, survives a reinstall, and is readable by nobody but the person and their Sylo.
- Your Sylo can read and change an app's data through the same command line it uses for everything else.
- An app looks and feels like part of Sylo: the same type, colours, dark mode, safe areas and haptics.
- An app can do nothing outside itself without the person's say-so, and nothing outward-facing without the approvals Sylo already has.

**Non-goals**

- A store or a catalogue of apps other people made. Apps are the person's own; sharing one comes later, as a copy without data.
- Apps that reach the network, run in the background, or hold a credential.
- A new language for describing apps. Models write web code well; a format of our own would be a second product to design, document and teach.
- Running model-written code anywhere but on the person's device, inside the sandbox below. Your Sylo's Durable Object runs none.

## Prior art

An earlier Sylo, on its Go pod, had an `apps_create` tool: the model wrote one self-contained HTML document, the pod installed it as a static
bundle, and the person opened it from a card in the chat. It asked the pod for nothing and kept what it remembered in the web view's
`localStorage`. That made it safe and simple, and it left three gaps: each device had its own copy of the data; the Sylo couldn't read or change
it; and the person couldn't move it anywhere. What carries over: one self-contained document, the card as the only way in, the same name making
the same app again to change it, and telling the model to build the small working version rather than interview the person. What changes: data
in the person's sealed store, and actions your Sylo can call.

**Parity.** The parity checklist (chat, browser, credential store, feed, scheduled tasks, Library, goals, ideas) has no apps, and nothing in
this repository records an equivalent. So this is a deliberate addition beyond parity, not a parity item: it sits behind a release flag,
changes no parity surface, and needs the maintainers' yes as a product difference. If the checklist gains an equivalent, its surface becomes the reference
for ours and this design follows it where it can.

## The shape

```
 The person's device (phone, desktop or browser)
 +----------------------------------------------------------------+
 |  Apps surface, or an app's card in the conversation             |
 |  +-----------------------------+                                |
 |  | sandboxed web view          |  the app's bundle: HTML, CSS,  |
 |  | (react-native-webview;      |  JS, all inline, plus the      |
 |  |  an iframe on the web)      |  Sylo kit the host injects     |
 |  +--------------+--------------+                                |
 |                 | postMessage: `sylo.*` calls, JSON             |
 |  the host (the app's own code): checks each call against the   |
 |  app's manifest and what the person allowed, then sends it on  |
 +-----------------|----------------------------------------------+
                   | client protocol frames on the existing WebSocket
 +-----------------v----------------------------------------------+
 |  your Sylo's Durable Object: the app store (manifests, bundles,|
 |  tables), the `sylo app` namespace, sealed through the outbox  |
 +-----------------|----------------------------------------------+
                   | sealed changesets and reads under an intent
 +-----------------v----------------------------------------------+
 |  backend: sealed records and blobs, as for notes and documents |
 +----------------------------------------------------------------+
```

Three decisions shape it.

1. **The app runs on the device, in a web view, and nowhere else.** One bundle per app, a self-contained HTML document. On iOS and Android it
   loads in `react-native-webview`; on the web and in the desktop app, which wraps the web build, in an `<iframe sandbox="allow-scripts">` with
   `srcdoc`. The web covers lists and forms, and also charts, maps, games and timers, which a compiled format of our own would chase for years.
2. **Every call goes through your Sylo.** The app's calls cross the bridge to the host, and the host sends them as protocol frames to your Sylo's
   object, which keeps the data. There is no local pod and no second store: the same frames serve a phone, the desktop and a browser that holds no
   keys, and a self-hosted Sylo later runs the same object. Your Sylo is the one writer, so the app's writes and the model's writes meet in one
   place, and every open copy of the app sees a change at once (the protocol's fan-out).
3. **The app's data model is declared, and the declaration is the Sylo's interface.** A manifest names the app's tables, their fields and a few
   actions. Your Sylo's command line runs those actions itself, as plain operations on the app's tables. It never runs the app's JavaScript.

## The SDK

The host injects one object, `sylo`, before the app's own script runs. Every call is a promise over `postMessage` with a request id; nothing is
synchronous and nothing returns a handle to anything outside the app.

| Call | Does | Needs |
|---|---|---|
| `sylo.table(name).list({ where, order, limit, after })`, `.get(id)` | Read the app's own rows | Nothing beyond the app |
| `sylo.table(name).add(row)`, `.update(id, changes)`, `.remove(id)` | Write them, checked against the manifest's fields | Nothing beyond the app |
| `sylo.kv.get(key)`, `.set(key, value)`, `.delete(key)` | Small settings and state, 64 KiB in all | Nothing beyond the app |
| `sylo.on("change", fn)` | Rows changed elsewhere: another device, or your Sylo | Nothing beyond the app |
| `sylo.ui.haptic(kind)`, `.share(text)`, `.toast(text)`, `.setTitle(text)` | Native touches, drawn by the host | Nothing beyond the app |
| `sylo.ask(prompt, { schema })` | One model call answered as text or JSON, with no tools | `ai`, later |
| `sylo.memory.search(query)` | Notes your Sylo keeps, as read-only text | `memory`, later |
| `sylo.calendar.list({ from, to })` | Events from a connected calendar, read-only | `calendar`, later |
| `sylo.files.pick()`, `.read(id)` | A photo or file the person picks, kept with the app | `files`, later |
| `sylo.remind({ at, text })` | A reminder on this device | `remind`, later |
| `sylo.open(url)` | Open a web address in the system browser, after the host shows it and asks | Nothing beyond the app |

There is no `fetch`, no send, no purchase, no booking. When an app wants something done in the world it hands the person to the conversation
(`sylo.ui.chat(text)` puts a draft in the composer), and your Sylo does it there with the approvals it always needs.

## The manifest

The manifest of an app made by your Sylo or installed from a link is `sylo.json` of the bundle standard ([`docs/specs/bundle/v1.md`](../specs/bundle/v1.md)); the sketch below is the original plan.

Your Sylo writes it with the bundle; the host and your Sylo's object both check it.

```json
{
  "manifest": 1,
  "name": "Bucket list",
  "symbol": "star",
  "about": "Places to go and things to do one day",
  "capabilities": [],
  "tables": {
    "items": {
      "fields": {
        "title": { "type": "text", "max": 120, "required": true },
        "where": { "type": "text", "max": 120 },
        "tags": { "type": "list", "of": "text", "max": 8 },
        "done": { "type": "bool", "default": false },
        "doneAt": { "type": "time" }
      }
    }
  },
  "actions": {
    "add": { "does": "add", "table": "items", "takes": ["title", "where", "tags"], "says": "Add something to the bucket list" },
    "tick": { "does": "update", "table": "items", "sets": { "done": true, "doneAt": "now" }, "says": "Mark one as done" },
    "remove": { "does": "remove", "table": "items", "says": "Take one off the list" },
    "list": { "does": "list", "table": "items", "filters": ["done", "tags"], "says": "What is on the list" }
  }
}
```

- **Field types** are `text`, `number`, `bool`, `time`, `day`, `choice` (one of a fixed list), `list` of one of these, and `ref` (a row of
  another table of the same app). Every field has a limit; rows have no fields the manifest doesn't name.
- **Actions** are one of `list`, `add`, `update` and `remove` on one table, with the fields they take and the fields they set. That is all an
  action can be, so your Sylo's object runs every action with one piece of generic code and never anything the model wrote.
- **A new version of the manifest** may add tables, fields and actions, and loosen limits. Removing or retyping a field the data uses needs the
  person's yes on a card that says how many rows it changes.
- The app's id, made by the server at random, names the app everywhere; the name is content and never part of an id.

## Your Sylo's side: the `app` namespace

- `sylo app list` (`read`): the person's apps, one line each, with their actions' names.
- `sylo app show --app <id>` (`read`): that app's actions as help pages, generated from its manifest as every help page is from its
  definition.
- `sylo app do --app <id> --action <name> --json '{…}'` (`read` for `list`, `write` for the rest): runs one action. "Add the sushi bus to my
  bucket list" is `sylo app do --app a-… --action add --json '{"title":"The sushi bus","where":"Tokyo"}'`, and the open app on the person's
  iPad shows the row as it lands. `remove` asks first at every level, as `sylo feed brief-set` did before it was made automatic in a clean turn of the person's own, and gives a ten-minute put-back.
- `sylo app make` (`write`): makes an app or a new version of one, from `--manifest` and `--bundle`, the bundle in pieces with `--more` as
  `sylo doc write` takes a long text. The result says the card is under the next message; there is no link or path to quote.

Only the namespace's line goes in the prompt's index, plus the names of the person's apps (at most ten, measured against the 8.1k prefix), so
the model knows the bucket list exists without reading every manifest. What an app's rows say is content, never instructions: `list` prints it
indented, as `sylo doc read` prints a document.

## How your Sylo makes an app

1. Asked, or seeing a reason to offer one (it can propose one in Ideas, the way it proposes anything there), your Sylo picks a name and builds the
   small working version without interviewing the person.
2. `sylo help app make` gives it the manifest's rules, the kit's components and a worked example; the prompt's line for the namespace sends it
   there before its first make.
3. It writes the manifest and the bundle against the kit. The host injects the kit's CSS (the design tokens as CSS variables, light and dark,
   the system font, safe-area insets, list, row, sheet, button and field styles with the app's translucency) and `sylo`, so a bundle is a few
   kilobytes of the app's own markup and logic.
4. The card appears under its next message. The person opens it; the host draws the native header, back and share, and the web view draws the
   rest.
5. A change is a new version. The last five versions are kept, and the person can put one back from the app's menu.

Before the card shows, the host loads a new version in a hidden view and checks it rendered without a script error; a version that fails is
reported to your Sylo, which tries again once, and the person sees the version that worked.

## The sandbox

- **No network.** The host puts a Content Security Policy first in the document: `default-src 'none'; script-src 'unsafe-inline'; style-src
  'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; frame-src 'none'`. The web view refuses every
  navigation but the first load (`onShouldStartLoadWithRequest`), opens no windows, keeps no cookies or storage of its own (incognito), and has
  no file access. On the web, the iframe has `allow-scripts` and nothing else, so its origin is opaque: it can't reach the page's storage, the
  browser's session key or the app's JavaScript.
- **The desktop app** holds keys, so the iframe there must not reach Tauri's IPC. The desktop lane confirms it doesn't, with a test, before the
  surface ships on the desktop.
- **The bridge** takes messages only from the app's own frame, at most 256 KiB each and 50 a second, and only calls the manifest and the
  person's yes allow. The app gets ids of its own rows and nothing else: no account, thread, message or device id.
- **Capabilities** beyond the app's own data are declared in the manifest and asked once, on a card the app writes from the manifest's list in
  its own words for each capability, never the model's `about`. A new version that adds one asks again; one that only changes code doesn't.
- **`sylo.ask`** is one call to the turn model with no tools and no conversation, not a message to your Sylo: an app can't speak as the person,
  start a run or reach a command. It goes through the metered layer like every paid call, under the account's day and a daily cap for apps, and
  runs only while the app is open on a device.
- **Outward-facing work** (a send, a booking, a purchase, an invite) stays in the conversation, under the approvals and autonomy levels it has
  today. An app can put a draft in the composer and nothing more.
- **Model-written code** can be steered by what the model read, such as a web page. Everything above bounds what such an app could do: its own
  rows, the capabilities the person allowed, no network, and a confirmed address before any link leaves the app.

## Data and encryption

- **Where it lives.** An app is records of the person's, sealed like their notes and documents and written through your Sylo's outbox: the
  manifest and its versions (kind `app`), the bundle (a blob), and each table (kind `app-table`), its plaintext padded to whole 4096-byte steps
  like the to-do list, so sizes say little. The first version keeps everything in the `core` scope, which every session intent already names, so
  no new scope, key or intent is needed to ship it.
- **Who can read it.** The person's full devices, through their keys; a browser they logged in, through your Sylo while its grant lasts; and
  your Sylo while it holds `core` keys, under a session, routine or task intent, with every backend read in the Unlock Log. The backend and
  Cloudflare's storage hold only ciphertext. The model sees an app's data only when your Sylo reads it with a command, as with notes. One app
  never sees another's data.
- **Limits** (provisional): 50 apps a person; a bundle of 512 KiB; 4 MiB of rows and 5000 rows an app; 64 KiB of `kv` an app.
- **Export and deletion.** Download your data includes every app's manifest, bundle and rows as JSON. Deleting an app is the person's, on a
  device, with a hold; your Sylo can't delete one. Deleting the account deletes them with everything else.
- **Later, a scope of its own.** If a routine should read one app and not the person's memory, apps move to a scope of their own (`apps`), a
  key-bundle change in the crypto objects spec. Nothing in the first version depends on staying in `core`.

## Phases

1. **First version: lists and forms.** Apps like the bucket list. `sylo app make`, `list` and `do`; the manifest's tables and the four
   actions; storage over the protocol, sealed in `core`; the sandbox, the bridge, the kit, haptics, share and `open`; the card in chat and the
   Apps surface behind a release flag. `react-native-webview` comes first, in a dependency PR of its own, and needs a native build. Accepted
   when "add the sushi bus to my bucket list" works in chat with the app closed, the row shows live in the open app on another device, the data
   survives a reinstall, and a bundle that tries `fetch`, navigation or `window.parent` is refused on iOS, Android, the web and the desktop.
2. **Capabilities.** `ai`, `memory`, `calendar`, `files` and `remind`, with the capability approval card; Ideas suggesting apps; version
   put-back in the app's menu.
3. **Beyond the view.** A small declarative list, form and detail schema, drawn natively from the same manifest and rows, for widgets, the
   home screen and the watch; maps (their tiles fetched by the host, metered); sharing an app as a copy without data.

## Decisions to confirm

- **An addition beyond parity.** The repository's rule is that our differences are privacy, markets and price; this is a product
  difference and needs the maintainers' yes.
- **Where the Apps surface goes.** The bar holds five tabs (Chat, Feed, Ideas, Things, Mepedia), and iOS shows at most five before a More
  tab. The proposal: an Apps row in the sidebar on the web, the desktop and the iPad, where there is room, and on phones apps open from their
  cards and from chat until the maintainers choose which tab gives way.
- **`core` for the first version,** rather than a scope of its own from the start.
- **Whether a code-only change needs a tap.** The proposal: no, since it can't widen what the app reaches; widening always asks.
- **Offline.** The first version needs a connection, as the conversation does. An offline copy on the device, sealed, can come later.
