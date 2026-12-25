// How the app's connect screens are wired, read from their source: a signed-in build never reaches the sample store, a disconnect only ever
// starts from its question, and connecting starts inside the press. These pin what a review would otherwise have to re-read each time.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const CONNECT = "apps/app/src/features/onboarding/connect";
const SETTINGS = "apps/app/src/features/settings";
const APP = "apps/app/src";
const CARDS = "apps/app/src/features/chat/onboarding";
const THINGS = "apps/app/src/features/things";
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
/** A file's code without its comments. */
const code = (path: string) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

describe("nothing sample shows in a signed-in build", () => {
  it("the live source and the words import nothing of the sample store", () => {
    for (const file of [`${CONNECT}/live.ts`, `${CONNECT}/view.ts`, `${CONNECT}/source.ts`, `${CONNECT}/look.ts`]) {
      expect(code(file), file).not.toMatch(/from "\.\/(?:connectors|sample|fake-core)"/);
    }
  });

  it("the screens take whichever source they're handed and never ask which build this is", () => {
    for (const file of [
      `${CONNECT}/ConnectSheet.tsx`,
      `${CONNECT}/ProviderRow.tsx`,
      `${SETTINGS}/ConnectorsScreen.tsx`,
      `${SETTINGS}/ConnectorDetailScreen.tsx`,
      `${SETTINGS}/DisconnectScreen.tsx`,
    ]) {
      const source = code(file);
      expect(source, file).not.toMatch(/\bMOCK\b/);
      expect(source, file).not.toMatch(/from "(?:@\/features\/onboarding\/connect|\.)\/(?:connectors|sample|fake-core)"/);
    }
  });

  it("the sample store and the dev states are picked in one place, and only in the sample-data build", () => {
    const wiring = code(`${CONNECT}/use-connectors.ts`);
    expect(wiring).toContain("if (MOCK) return stood ?? sample;");
    expect(wiring).toContain("return liveSource(core);");
    // a dev state can't be set in a build with a backend
    expect(wiring).toContain('const fake = __DEV__ && MOCK ? (require("./fake-core") as typeof import("./fake-core")) : undefined;');
    expect(wiring).toMatch(/export function setDevConnectors\(state: string \| undefined\): void \{\s+if \(!fake\) return;/);
  });

  it("the prototype's notes and the texts and calls block are gone from the page and the sheet", () => {
    for (const file of [
      `${CONNECT}/ConnectSheet.tsx`,
      `${SETTINGS}/ConnectorsScreen.tsx`,
      `${SETTINGS}/ConnectorDetailScreen.tsx`,
      `${SETTINGS}/DisconnectScreen.tsx`,
    ]) {
      expect(code(file), file).not.toMatch(/Prototype|ProtoNote|Sample account|Texts and calls|Undo/);
    }
  });
});

describe("a disconnect asks first", () => {
  it("the pages and their rows never disconnect: a connector's detail opens the question", () => {
    for (const file of [
      `${SETTINGS}/ConnectorsScreen.tsx`,
      `${SETTINGS}/ConnectorDetailScreen.tsx`,
      `${CONNECT}/ProviderRow.tsx`,
      `${CONNECT}/ConnectSheet.tsx`,
    ]) {
      expect(code(file), file).not.toMatch(/\.disconnect\(/);
    }
    expect(code(`${SETTINGS}/ConnectorDetailScreen.tsx`)).toContain('router.push("/settings/disconnect" as Href)');
    // the list only opens a connector's detail (and the sheet to connect one that has no account): it has no way to the question
    expect(code(`${SETTINGS}/ConnectorsScreen.tsx`)).not.toContain("/settings/disconnect");
  });

  it("the question disconnects only from its Disconnect button, never from being closed", () => {
    const question = code(`${SETTINGS}/DisconnectScreen.tsx`);
    expect(question.match(/\.disconnect\(/g)).toHaveLength(1);
    expect(question).toContain("onPress={disconnect}");
    // Escape, the backdrop and a swipe are Not now
    expect(question).toContain("onDismiss={keep}");
    expect(question.match(/const keep = \(\) => \{[\s\S]*?\n {2}\};/)?.[0]).not.toContain("disconnect(");
  });

  it("the question is about the account whose row was pressed, and that is the one it disconnects", () => {
    const page = code(`${SETTINGS}/ConnectorDetailScreen.tsx`);
    expect(page).toContain("onDisconnect={() => askToDisconnect(row.id)}");
    expect(page).toContain("onReconnect={() => connect(row.id)}");
    expect(page.match(/const askToDisconnect = \(account: string\) => \{[\s\S]*?\n {2}\};/)?.[0]).toContain("disconnectIntent.set(account);");
    const question = code(`${SETTINGS}/DisconnectScreen.tsx`);
    expect(question).toContain("const [id] = useState(() => disconnectIntent.get());");
    expect(question).toContain("const account = state.accounts.find((a) => a.id === id);");
    expect(question).toContain("source.disconnect(account.id);");
    // the words it shows are that account's
    expect(question).toMatch(/disconnectWords\(\s*account,/);
  });
});

describe("search, Featured, and the connect sheet's foot", () => {
  it("the list has a search above its tabs, and Featured only on Available while nothing is searched, its cards the view's rows", () => {
    const list = code(`${SETTINGS}/ConnectorsScreen.tsx`);
    expect(list).toContain("<SearchField");
    expect(list).toContain("setQuery");
    expect(list.indexOf("<SearchField")).toBeLessThan(list.indexOf("<Segmented"));
    expect(list).toContain("connectorsView(state, query)");
    expect(list).toContain('tab === "available" && !searching && view.featured.length > 0');
    expect(list).toContain("<FeaturedConnectors rows={view.featured}");
    const cards = code(`${SETTINGS}/FeaturedConnectors.tsx`);
    // a card says only what its row says: no connector is named in the component
    expect(cards).not.toMatch(/Google|Notion|GitHub|Dropbox|Todoist/);
    expect(cards).toContain("{row.title}");
    expect(cards).toContain("{row.line}");
  });

  it("Continue and Cancel are the connect sheet's foot, outside its scroll, so large text never hides them", () => {
    const sheet = code(`${CONNECT}/ConnectSheet.tsx`);
    expect(sheet).toContain("foot={foot}");
    const scroll = sheet.match(/<ScrollView ref=[\s\S]*?<\/ScrollView>/)?.[0] ?? "";
    expect(scroll).toContain("{body}");
    expect(scroll).not.toContain("<Button");
    expect(scroll).not.toContain("<DeclineButton");
    // one foot a step (which mailbox, who connects it, what it may do), and no answer in any step's body
    const feet = sheet.match(/\n {4}foot = \([\s\S]*?\n {4}\);\n/g) ?? [];
    expect(feet).toHaveLength(3);
    const bodies = sheet.match(/\n {4}body = \([\s\S]*?\n {4}\);\n/g) ?? [];
    expect(bodies).toHaveLength(3);
    for (const body of bodies) {
      expect(body).not.toContain("<Button");
      expect(body).not.toContain("<DeclineButton");
    }
    const foot = feet.join("");
    // each step's answers are their own buttons: a Continue that kept its state across steps clipped the longer words of the next
    expect(foot).toContain('<View key="pick"');
    expect(foot).toContain('<View key="intro"');
    expect(foot).toContain('<View key="level"');
    expect(foot).toContain('testID="connect-intro-go"');
    expect(foot).toContain('testID="connect-go"');
    // the mailbox step's rows are its ways on, so its foot is the way out alone
    const pick = feet.find((each) => each.includes('<View key="pick"')) ?? "";
    expect(pick).toContain("<DeclineButton label={pick.cancel} onPress={cancel}");
    expect(pick).not.toContain("<Button");
  });
});

describe("which account a sheet is about never rides in an address", () => {
  it("the page opens the sheet and the question by their bare routes, and hands the account over in memory", () => {
    const pushesOf = (file: string) => code(file).match(/router\.(?:push|replace|navigate)\([^)]*\)/g) ?? [];
    // the list opens a connector's detail by its provider's id (a connector, never an account), and the sheet by its bare route
    expect(pushesOf(`${SETTINGS}/ConnectorRow.tsx`)).toEqual([
      'router.push({ pathname: "/settings/connector", params: { provider } } as unknown as Href)',
      'router.push("/settings/connect-sheet" as Href)',
    ]);
    expect(code(`${SETTINGS}/ConnectorRow.tsx`)).toContain("connectIntent.set({ provider });");
    const detail = code(`${SETTINGS}/ConnectorDetailScreen.tsx`);
    expect(pushesOf(`${SETTINGS}/ConnectorDetailScreen.tsx`)).toEqual([
      'router.push("/settings/connect-sheet" as Href)',
      'router.push("/settings/disconnect" as Href)',
      'router.push("/settings/connector-permissions" as Href)',
    ]);
    expect(detail).toContain("permissionsIntent.set(provider, { account });");
    expect(detail).toContain("connectIntent.set({ provider, again });");
  });

  it("the question reads nothing from its address, and the sheet only a provider's id", () => {
    expect(code(`${SETTINGS}/DisconnectScreen.tsx`)).not.toMatch(/useLocalSearchParams|useGlobalSearchParams|params\./);
    const sheet = code(`${CONNECT}/ConnectSheet.tsx`);
    expect(sheet).toContain("useLocalSearchParams<{ provider?: string; autoplay?: string; step?: string; y?: string }>()");
    // the lapsed account being connected again comes from the row's press alone
    expect(sheet).toContain('const named = intent !== undefined && "provider" in intent ? intent : undefined;');
    expect(sheet).toContain("named?.again ? state.accounts.find((a) => a.id === named.again && a.provider === provider?.id) : undefined");
    // a press that asked for the person's email names no mailbox, in the address or in memory: the sheet reads the ones offered
    expect(sheet).toContain('const asksEmail = intent !== undefined && "email" in intent;');
    expect(sheet).toContain("const mail = mailboxes(state.providers);");
  });

  it("the plain page's old address lands on Connectors", () => {
    expect(code("apps/app/src/app/settings/accounts.tsx")).toContain('<Redirect href={"/settings/connectors" as Href} />');
  });
});

describe("AI & your data is one calm section", () => {
  it("says who helps run Sylo in a few plain words, with no vendor, model or infrastructure named and no list of recipients", () => {
    const page = code(`${SETTINGS}/AiDataScreen.tsx`);
    expect(page).not.toContain("Recipients");
    expect(page).not.toContain("useConnectorsState");
    const words = [...page.matchAll(/line: t`([^`]*)`/g)].map((m) => m[1]).join(" ");
    expect(words).toContain("not to keep it or train on it");
    expect(words).toContain("Stored encrypted");
    expect(words).toContain("not end-to-end");
    expect(words).not.toMatch(/OpenRouter|DeepSeek|Exa|Cloudflare|Railway|Firebase|Google/i);
  });
});

describe("connecting starts in the press", () => {
  it("on the web, the sheet's Continue calls the source before it closes, with nothing awaited first", () => {
    const sheet = code(`${CONNECT}/ConnectSheet.tsx`);
    const go = sheet.match(/const go = \(\) => \{[\s\S]*?\n {2}\};/)?.[0] ?? "";
    const web = go.match(/if \(WEB\) \{[\s\S]*?\n {4}\}/)?.[0] ?? "";
    expect(web).toContain("source.connect(provider.id, level, 0, again?.id);");
    expect(web.indexOf("source.connect(")).toBeLessThan(web.indexOf("close()"));
    expect(web).not.toMatch(/await|setTimeout|then\(/);
    // nothing before the web's branch waits either
    expect(go.slice(0, go.indexOf("if (WEB)"))).not.toMatch(/await|setTimeout|then\(/);
    expect(sheet).toContain("onPress={go}");
  });

  it("the first step's Continue, for a provider your Sylo connects through Composio, only moves on to the level step", () => {
    const sheet = code(`${CONNECT}/ConnectSheet.tsx`);
    // it only notes when it moved on, so the second tap of a double tap, landing on the level step's Continue in its place, opens nothing
    expect(sheet).toMatch(/onPress=\{\(\) => \{\s*if \(sameTap\(\)\) return;\s*steppedAt\.current = Date\.now\(\);\s*setStep\("level"\);\s*\}\}/);
    expect(sheet).toContain("const sameTap = () => Date.now() - steppedAt.current < DOUBLE_TAP_MS;");
    expect(sheet).toContain("if (answered.current || !provider || sameTap()) return;");
    // the sign-in opens from one button alone, the level step's, so it stays inside that press on the web
    expect(sheet.match(/onPress=\{go\}/g)).toHaveLength(1);
    expect(sheet).toMatch(/const onIntro = !picking && intro !== undefined && step === "intro";/);
  });

  it("with more than one mailbox offered, a press that asked for the person's email is asked which first, and picking one connects nothing", () => {
    const sheet = code(`${CONNECT}/ConnectSheet.tsx`);
    // none comes picked: only the one mailbox there is, as the sheet opens, is taken without asking
    expect(sheet).toContain("const [mailbox, setMailbox] = useState(() => (asksEmail && mail.length === 1 ? mail[0]?.id : undefined));");
    expect(sheet).toContain("const picking = asksEmail && provider === undefined && mail.length > 0;");
    // a row's press only moves on to that mailbox's steps, at its own starting level; the second tap of a double tap changes nothing there
    const choose = sheet.match(/const choose = \(id: string\) => \{[\s\S]*?\n {2}\};/)?.[0] ?? "";
    expect(choose).toMatch(/setLevel\(startingLevel\(picked\.levels\)\);\s*setMailbox\(picked\.id\);/);
    expect(choose).toContain("steppedAt.current = Date.now();");
    expect(choose).not.toMatch(/\.connect\(|close\(\)/);
    expect(sheet).toContain("<MailboxPick rows={pick.rows} hint={pick.hint} onPick={choose} />");
    // closed before a mailbox was picked, by Cancel or by a swipe: nothing connected, and the opener hears it
    expect(sheet).toContain("else if (picking) onCancelPick?.();");
    expect(sheet).toContain("else if (asksEmail) onCancelPick?.();");
    // the rows are one component drawn alike, each ending in the same mark, and none is a radio (MailboxPick.render.test.ts draws them)
    const rows = code(`${CONNECT}/MailboxPick.tsx`);
    expect(rows).toContain("<MailboxRow row={row} hint={hint} onPress={() => onPick(row.id)} />");
    expect(rows).not.toMatch(/accessibilityRole="radio"|checked|selected/);
  });

  it("only Continue connects: Cancel, a swipe, Escape and the backdrop start nothing", () => {
    const sheet = code(`${CONNECT}/ConnectSheet.tsx`);
    const go = sheet.match(/const go = \(\) => \{[\s\S]*?\n {2}\};/)?.[0] ?? "";
    expect(sheet.match(/\.connect\(/g)).toHaveLength(2);
    expect(go.match(/\.connect\(/g)).toHaveLength(2);
    expect(sheet).toContain("onDismiss={cancel}");
  });

  it("on a phone, where the system's sheet needs no press, the source holds it until the connect sheet has gone down", () => {
    const sheet = code(`${CONNECT}/ConnectSheet.tsx`);
    const go = sheet.match(/const go = \(\) => \{[\s\S]*?\n {2}\};/)?.[0] ?? "";
    const phone = go.slice(go.lastIndexOf("return;"));
    expect(phone).toContain("source.connect(provider.id, level, SHEET_GONE_MS, again?.id);");
    expect(sheet).toMatch(/const SHEET_GONE_MS = \d+;/);
    // the wait is the source's to keep, where one start at a time is kept and the page shows it: the sheet, unmounted by then, keeps no
    // timer of its own that a second press couldn't see
    expect(go).not.toMatch(/setTimeout|await|then\(/);
  });

  it("the live source calls the core in that same call when there is no wait, and holds one start at a time when there is", () => {
    const live = code(`${CONNECT}/live.ts`);
    const connect = live.match(/ {2}connect\(provider: string, level: PermissionLevel, after = 0, again\?: string\): void \{[\s\S]*?\n {2}\}/)?.[0] ?? "";
    // nothing held, nothing still getting ready, or it does nothing: one waiting on the provider's page is ended by the next start
    expect(connect).toContain('this.#held !== undefined || core.getSnapshot().attempt?.phase === "preparing") return;');
    // with no wait, the core is reached before anything waits
    const straight = connect.slice(0, connect.indexOf("this.#begin(core, provider, level, again);"));
    expect(straight).toContain("if (after <= 0) {");
    expect(straight).not.toMatch(/await|setTimeout|then\(/);
    const begin =
      live.match(/ {2}#begin\(core: ConnectCoreLike, provider: string, level: PermissionLevel, again\?: string\): void \{[\s\S]*?\n {2}\}/)?.[0] ?? "";
    // a lapsed account asked for at its own level goes through the core's reconnect, which is its connect at that level
    expect(begin).toContain("const made = same ? core.reconnect(again) : core.connect(provider, level);");
    expect(begin.slice(0, begin.indexOf("core.connect("))).not.toMatch(/await|setTimeout|then\(/);
  });
});

describe("Calendar's Coming soon row", () => {
  it("shows while the build says so and no provider your Sylo offers serves calendars", () => {
    expect(code(`${SETTINGS}/ConnectorsScreen.tsx`)).toContain(
      '{tab === "available" && !searching && RELEASE.settings.calendarSoon && !state.providers.some((p) => p.calendar) ? <CalendarSoon /> : null}',
    );
  });
});

describe("a connect sheet opened from outside Settings connects as one opened over Settings → Connectors", () => {
  it("every place that opens the sheet is one of the known entry points, so a new one is wired before it ships", () => {
    const opening = /["'`]\/settings\/connect-sheet["'`]/;
    const files = readdirSync(join(ROOT, APP), { recursive: true, encoding: "utf8" })
      .map((file) => `${APP}/${file.replaceAll("\\", "/")}`)
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && read(file).includes("/settings/connect-sheet") && opening.test(code(file)));
    expect(files.sort()).toEqual(
      [
        `${CARDS}/actions.ts`,
        `${SETTINGS}/ConnectorDetailScreen.tsx`,
        `${SETTINGS}/ConnectorPermissionsScreen.tsx`,
        `${SETTINGS}/ConnectorRow.tsx`,
        `${SETTINGS}/shell/SettingsShell.tsx`,
        `${THINGS}/starter-targets.ts`,
      ].sort(),
    );
  });

  it("each hands the sheet what it is for in memory before the sheet opens, as Connectors' rows do, and email names no mailbox", () => {
    expect(code(`${CARDS}/actions.ts`)).toMatch(/connect\(\): void \{\s+ports\.intend\(EMAIL_PROVIDER\);\s+ports\.push\(CONNECT_SHEET\);/);
    expect(code(`${CARDS}/device.ts`)).toContain("intend: (provider, again) => connectIntent.set(again === undefined ? { provider } : { provider, again }),");
    // the email card asks for the person's email, so the sheet asks which mailbox where more than one is offered; a card that names an app keeps its provider
    const device = code(`${CARDS}/device.ts`);
    expect(device).toMatch(/function connectEmail\(\): void \{\s+connectIntent\.set\(\{ email: true \}\);\s+router\.push\(CONNECT_SHEET\);/);
    expect(device).toContain("export const act = Object.assign(cardActions(DEVICE_PORTS), { connect: connectEmail });");
    const press = code(`${THINGS}/starter-press.ts`);
    const intend = press.indexOf(
      'if (target.kind === "connect") connectIntent.set(starter === EMAIL_STARTER ? { email: true } : { provider: target.provider });',
    );
    expect(press).toContain('const EMAIL_STARTER = "connect-email";');
    expect(intend).toBeGreaterThan(-1);
    expect(intend).toBeLessThan(press.indexOf("router.push(href as Href);"));
    expect(code(`${THINGS}/starter-targets.ts`)).toContain('"connect-email": { kind: "connect", provider: "gmail" },');
    // a permissions panel connects again the account whose grant lacks a class: the same account, so it keeps its id and permissions
    const panel = code(`${SETTINGS}/ConnectorPermissionsScreen.tsx`);
    const again = panel.indexOf("connectIntent.set({ provider, again: account.id });");
    expect(again).toBeGreaterThan(-1);
    expect(again).toBeLessThan(panel.indexOf('router.push("/settings/connect-sheet" as Href);'));
  });

  it("on a phone the sheet goes with all of Settings there is, so the screen it was opened from keeps the connection watched", () => {
    // the live source starts a held connection only while someone watches: over Connectors the page does, elsewhere the opener must
    expect(code(`${CONNECT}/live.ts`)).toContain("if (this.#listeners.size === 0) {");
    const wiring = code(`${CONNECT}/use-connectors.ts`);
    expect(wiring).toMatch(
      /export function useConnectWatch\(\): void \{\s+const source = useConnectorsSource\(\);\s+useEffect\(\(\) => source\.subscribe\(watching\), \[source\]\);/,
    );
    expect(wiring).toMatch(/export function ConnectWatch\(\): null \{\s+useConnectWatch\(\);\s+return null;/);
    // the chat card, wherever it offers Connect
    const cards = code(`${CARDS}/OnboardingCards.tsx`);
    // the card draws its taps whenever it isn't answered, and the taps keep the connection watched before they offer Connect
    expect(cards).toContain('view.phase === "outcome" ? <ConnectOutcome view={view} /> : <ConnectTaps view={view} />');
    const offered = cards.match(/function ConnectTaps\([\s\S]*?\n\}/)?.[0] ?? "";
    expect(offered).toContain("<ConnectWatch />");
    expect(offered.indexOf("<ConnectWatch />")).toBeLessThan(offered.indexOf("onPress={act.connect}"));
    // a to-do's row and its page, wherever its button opens the sheet
    expect(code(`${THINGS}/TaskRow.tsx`)).toContain("{todo && opensConnect(thing) ? <ConnectWatch /> : null}");
    expect(code(`${THINGS}/TodoParts.tsx`)).toContain("{opensConnect(thing) ? <ConnectWatch /> : null}");
    expect(code(`${THINGS}/starter-targets.ts`)).toMatch(/STARTER_TARGETS\[starter\]\?\.kind === "connect"/);
  });
});
