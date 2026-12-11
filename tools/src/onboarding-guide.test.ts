// biome-ignore-all lint/security/noSecrets: lines of the app's code, which only look random to the check.
// The onboarding guide (features/onboarding/guide): its tasks open the real screens, reused rather than copied (the shared connect sheet
// on the connect screens' own source, Mepedia's Import on Mepedia's own source), the import page goes back to the guide inside
// onboarding, and the screen keeps its promises on motion and access. The record, the walk and the words are unit-tested beside the
// code (tasks.test.ts, record.test.ts, walk.test.ts, path.test.ts); these pin the glue from the source.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SRC = "apps/app/src";
const GUIDE = `${SRC}/features/onboarding/guide`;
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
/** A file's code without its comments. */
const code = (path: string) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");

function files(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const path = `${dir}/${name}`;
    if (statSync(join(ROOT, path)).isDirectory()) {
      return files(path);
    }
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("the guide's routes", () => {
  it("are its screen, the shared connect sheet on the connect screens' own source, and Mepedia's Import on Mepedia's own source", () => {
    expect(code(`${SRC}/screens/(onboarding)/guide.tsx`).trim()).toBe('export { Guide as default } from "@/features/onboarding/guide/Guide";');
    const connect = code(`${SRC}/screens/(onboarding)/guide-connect.tsx`);
    // Settings' sheet and source: the person's real accounts in a build with a backend, never the sample store's own source
    // closed with nothing connected, at a provider's steps or before a mailbox was picked: the creature hears it either way
    expect(connect).toContain("<ConnectSheet source={source} onCancel={closed} onCancelPick={closed} />");
    expect(connect).toContain("const source = useConnectorsSource();");
    expect(connect).not.toContain("sampleConnectors");
    expect(connect).toContain('tellGuide({ kind: "sheet-closed" })');
    // opened with no guide under it (a reload on the web, a typed address), the sheet could only close onto nothing: the guide instead
    expect(connect).toContain("const [under] = useState(() => router.canGoBack());");
    expect(connect).toMatch(/if \(!under\) return <Redirect href=\{"\/guide" as Href\} \/>;\s*return <ConnectSheet/);
    const imported = code(`${SRC}/screens/(onboarding)/guide-import.tsx`);
    expect(imported).toContain("const { brings, hasPages } = useMepediaSource();");
    // followed, and an ended import settled when the page goes, whichever way it was left
    expect(imported).toContain("useGuideImport(brings, { leaves: true });");
    // the label names your Sylo: "Back to " and its name, in a template literal
    expect(imported).toMatch(/guide=\{\{ back: t`Back to \$\{name\}`, onBack: backToGuide \}\}/);
    expect(imported).toContain('if (brings === undefined) return <Redirect href={"/guide" as Href} />;');
  });

  it("sit in onboarding's stack: the guide fades in with no way back to the egg, its sheet the shared sheet, its import pushed", () => {
    const layout = code(`${SRC}/screens/(onboarding)/_layout.tsx`);
    expect(layout).toContain('<Stack.Screen name="guide" options={{ animation: "fade", gestureEnabled: false }} />');
    expect(layout).toContain('<Stack.Screen name="guide-connect" options={detailOptions} />');
    expect(layout).toContain('<Stack.Screen name="guide-import" />');
  });

  it("only the guide leads to its tasks' routes", () => {
    const leading = files(SRC)
      .filter((f) => /["'`]\/guide-(?:connect|import)\b/.test(code(f)))
      .sort();
    expect(leading).toEqual([`${GUIDE}/Guide.tsx`]);
  });
});

describe("reused, not copied", () => {
  it("the guide reaches the connect core and the notes only through the screens' own sources and hooks", () => {
    for (const file of files(GUIDE)) {
      const src = code(file);
      expect(src, file).not.toMatch(/from "@\/core\//);
      expect(src, file).not.toMatch(/useSession\b/);
      expect(src, file).not.toMatch(/liveNoted|liveMepedia|LiveConnectors/);
    }
    expect(code(`${GUIDE}/use-guide.ts`)).toContain("const source = useConnectorsSource();");
    expect(code(`${GUIDE}/Guide.tsx`)).toContain("const { brings, pages: pagesSource } = useMepediaSource();");
  });

  it("the guide's connect follows every state the source shows, not only the ones drawn, and takes what is there at once", () => {
    const hooks = code(`${GUIDE}/use-guide.ts`);
    expect(hooks).toMatch(/following = followConnect\(following, now\);\s*takeConnectors\(now\);/);
    expect(hooks).toMatch(/take\(\);\s*return source\.subscribe\(take\);/);
    expect(hooks).toMatch(/take\(\);\s*const stop = brings\.subscribe\(take\);/);
  });

  it("the guide's connect asks for the connect sheet in memory, never in the address, and never picks a mailbox for the person", () => {
    const guide = code(`${GUIDE}/Guide.tsx`);
    // what it asks for is the tasks' to say (tasks.test.ts): the one mailbox offered, or the person's email, for the sheet to ask which
    expect(guide).toMatch(
      /const ask = connectAsk\(connectors\);\s*if \(!ask \|\| !mayOpen\(\)\) return;\s*connectIntent\.set\(ask\);\s*router\.push\("\/guide-connect" as Href\);/,
    );
    // no first mailbox found here, and no provider named
    expect(guide).not.toMatch(/providers\.find\(\(p\) => p\.mail\)/);
    expect(guide).not.toMatch(/connectIntent\.set\(\{ provider/);
    // the row names every mailbox offered, and one alone only where one is offered
    const tasks = code(`${GUIDE}/tasks.ts`);
    expect(tasks).toContain("const providerName = eitherOf(mailboxes(state.providers).map((p) => p.name));");
    expect(tasks).toMatch(/if \(mail\.length === 1\) return \{ provider: only\.id \};[\s\S]*?return \{ email: true \};/);
  });
});

describe("Mepedia's Import, opened from the guide", () => {
  const screen = code(`${SRC}/features/mepedia/ImportScreen.tsx`);

  it("goes back to the guide from its done state, in place of the way to Mepedia, and offers nothing that leads out of onboarding", () => {
    expect(screen).toMatch(/if \(guide\) \{\s*guide\.onBack\(\);\s*return;\s*\}/);
    expect(screen).toContain('const shown = guide && view ? { ...view, see: view.kind === "done" ? guide.back : undefined, remove: undefined } : view;');
    expect(screen).toContain("const past = !guide && does.removes && run === undefined ? pastImports(state.lines, now) : [];");
    expect(screen).toMatch(/\{guide \? null : \(\s*<PressableScale\s*onPress=\{\(\) => takes\(\) && openSettingsPage\("ai-data"\)\}/);
    expect(screen).toMatch(/<Going\s*run=\{run\}\s*view=\{shown\}/);
  });

  it("shows its own back button and title inside onboarding on every platform, the back button going to the guide", () => {
    // no system header on any platform (TabStack, and onboarding's stack has none): the screen's own PageTop, the way back going to the guide
    expect(screen).not.toMatch(/NATIVE_HEADER|ownHeader/);
    expect(screen).toMatch(/<PageTop\s+label=\{t`Back`\}\s+onBack=\{guide \? guide\.onBack : leaveImport\}\s+title=\{t`Import memories`\}/);
  });

  it("is let go of when the page goes, however it was left (a swipe, the system's back, its own buttons): record.test.ts drives leaveImport", () => {
    const hooks = code(`${GUIDE}/use-guide.ts`);
    expect(hooks).toMatch(/const stop = brings\.subscribe\(take\);\s*return \(\) => \{\s*stop\(\);\s*if \(leaves\) leaveImport\(brings\);\s*\};/);
    expect(hooks).toMatch(/if \(router\.canGoBack\(\)\) router\.back\(\);\s*else router\.replace\("\/guide" as Href\);/);
  });
});

describe("the guide's screen", () => {
  const guide = code(`${GUIDE}/Guide.tsx`);

  it("goes on by the walk: Done for now while a task is open, Continue once all are answered", () => {
    expect(guide).toContain("const next = STEP_ROUTE[leftGuide()];");
    expect(guide).toMatch(/if \(next === STEP_ROUTE\.done \|\| next === STEP_ROUTE\.autonomy\) router\.replace\(href\);\s*else router\.push\(href\);/);
    expect(guide).toContain("label={settled ? t`Continue` : t`Done for now`}");
  });

  it("hops only where Reduce Motion is off, and says each reaction once on iOS, its words a live region elsewhere", () => {
    expect(guide).toMatch(/announce\(said\.words, \{ shownIn: "live-region" \}\);\s*if \(said\.hop && !reduced\) \{/);
    expect(guide).toContain("const travel = reduced ? 0 : distance.base;");
    // the live region is one line that stays while the bubble swaps (a region that is itself new isn't heard on the web or Android); the
    // bubble, keyed by what was told, is not one
    expect(guide.match(/aria-live="polite"/g)).toHaveLength(1);
    expect(guide).toMatch(
      /<Text\s*style=\{styles\.offscreen\}\s*accessibilityLiveRegion="polite"\s*aria-live="polite"\s*accessibilityElementsHidden=\{IOS\}\s*>\s*\{`\$\{name\} says: \$\{said\.words\}`\}/,
    );
    // keyed by what was told, or by the filing's own line while your Sylo sorts what came in
    expect(guide).toContain('const lineKey = filing ? "sorting" : (heard?.seq ?? "opening");');
    expect(guide).toMatch(/<Animated\.View\s*key=\{lineKey\}(?:(?!aria-live)[\s\S])*?<\/Animated\.View>/);
  });

  it("keeps the creature out of a screen reader's way, its words carrying the meaning", () => {
    expect(guide).toContain('<View style={styles.ledge} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">');
  });

  it("is a list of tasks with their state in words, a progress bar, and press targets of at least 34 pt", () => {
    expect(guide).toContain('role="list" aria-label={t`Things to set up`}');
    expect(guide).toContain('<View role="listitem" style={styles.row}>');
    expect(guide).toContain("<View style={styles.words} accessible accessibilityLabel={view.label}>");
    expect(guide).toContain('accessibilityRole="progressbar"');
    expect(guide).toContain("accessibilityValue={{ min: 0, max: total, now: done, text: words }}");
    expect(guide).toContain("const TARGET = 34;");
    expect(guide).toMatch(/pill: \{ minHeight: TARGET,/);
    expect(guide).toMatch(/skip: \{ minHeight: TARGET, minWidth: TARGET,/);
  });

  it("stands its dev states up only in the sample-data build's dev runs", () => {
    expect(guide).toContain("const dev = __DEV__ && MOCK && params.state ? DEV[params.state] : undefined;");
  });
});
