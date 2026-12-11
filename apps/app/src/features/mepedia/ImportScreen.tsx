/**
 * Import memories (Mepedia → Import): bring in what another AI knows about you. Everything comes in at once, each line marked as from
 * that assistant; you correct or forget any of it afterwards, or take the whole import out again. No review step, and nothing to
 * confirm: pasting the reply, or choosing the file, is the import.
 *
 *   Bring in what other apps know about you.
 *   [ChatGPT] [Claude] [Gemini] [Muse] [Hermes] [Other]    the apps' own logos, after choosing Quick or Deep import
 *
 *   ┌ ① Copy the prompt                 [Copy]  ┐
 *   │ ② Send it in ChatGPT              [Open]  │
 *   │ ③ Paste its reply                [Paste]  │           the clipboard, read once, on the press
 *   └───────────────────────────────────────────┘
 *   ┌ ▤ Bring in a file               [Choose]  ┐           a text or Markdown file (noted/pick-file)
 *   └───────────────────────────────────────────┘
 *   Everything in it comes in at once, as notes Sylo can read. …
 *
 *   Brought in before                                       read from the notes themselves (noted/import-view pastImports)
 *   From ChatGPT · Mon, Oct 12 · 9 notes                 ›  opens the page that takes that import out again
 *
 *   on its way   Bringing in 180 lines… 100 of 180 lines done so far.
 *   stopped      The import stopped part-way · why · [ Send the rest ] [ Stop here ]
 *   done         [logo ✓] 9 notes brought in · what was skipped, held back, cut or not sent, each with its number
 *                [ See them in Mepedia ] [ Remove these 9 ] [ Import more ]
 *
 * - One screen, whatever it runs on: it draws a `BringsSource` (noted/source) and never asks which. A build with a backend hands it
 *   your Sylo's notes; the sample-data build hands it the sample pages (noted/sample-import), and with them the two things only
 *   samples have (`extras`): a pretend reply for a dev link, and "Let Sylo do it" (ImportFetch), which plays one.
 * - The text is cut into lines on this device (noted/import-lines) and shown to no one first: not the lines, not a count to agree to.
 *   What it holds is never drawn here as anything, so nothing in it can be a link, a heading or a button.
 * - Every number is your Sylo's own answer, and every line this device didn't send has its number too (noted/import-view).
 * - Where the clipboard can't be read, or holds nothing, a field to paste into opens: the same import, with the paste done by hand.
 * - An import outlives this screen: leave and come back, and it is where it got to. The tap for how it ended is felt once, not each
 *   time the page is opened on it.
 * - The page changes by itself when an import starts, stops or ends, and its buttons change with it. A press in the half second after
 *   that does nothing: the button under the finger may not be the one it aimed at (features/chat/cards/rest).
 *
 * - Opened from onboarding's guide (`guide`): the same screen, inside onboarding. Its done state goes back to the guide ("Back to Maple")
 *   in place of "See them in Mepedia", and what leads out of onboarding (taking an import out again, imports made before, the link to
 *   Settings) isn't offered: those open once onboarding is over, in Mepedia and Settings. Its own back button and title show on every
 *   platform (onboarding's stack has no header).
 *
 * Dev, in the sample-data build: /mepedia/import?from=Claude · &method=fetch · &autoplay=fetch (it fetches by itself) · &sample=1 (the
 * sample reply comes straight in) · &y=<offset>|end. On a dev state of the list (/mepedia?noted=listed first), the same route runs on
 * the pretend session. With ?way=deep&from=Muse&muse=1 the made-up Muse files (deep/muse-sample) are read at once, for the dry run; ?way=deep&from=ChatGPT&muse=history reads a made-up three-year history, for its span and estimate; &cap=none is a connection without the capability.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import * as Clipboard from "expo-clipboard";
import { type Href, router, useLocalSearchParams, useNavigation } from "expo-router";
import { SymbolView } from "expo-symbols";
import { type ComponentType, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, BackHandler, Platform, StyleSheet, TextInput, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { openApp } from "@/core/links/open-url";
import { copyLabel } from "@/core/platform/copy-feedback";
import { useCopy } from "@/core/platform/use-copy";
import { announce, haptic, layout, radius, typeScale, useScreenFocused, useTheme } from "@/design";
import { useDevScroll } from "@/dev/useDevScroll";
import { takesPress } from "@/features/chat/cards/rest";
import { standInSource } from "@/features/chat/paste/dev-source";
import { originOf } from "@/features/chat/paste/import-words";
import { importDesk, pasteDev } from "@/features/chat/paste/paste-link";
import { ErrorLine } from "@/features/settings/parts";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { useNow } from "@/features/things/useNow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { usePageColumn } from "@/nav/frame";
import { dropOrigin, hasOrigin, takeOrigin } from "@/nav/origin";
import { PageTop, pageTopInset } from "@/nav/PageTop";
import { ScrollEdge } from "@/nav/TabTitle";
import { useScrollEdge, withEdgeSizes } from "@/nav/useScrollEdge";
import { RELEASE } from "@/release";
import { useAgentName } from "@/state/onboarding";
import { Button, lastWordsTogether, PressableScale, Text } from "@/ui";
import type { ScrollViewInstance } from "@/ui/rn-refs";
import { AssistantLogo } from "./AssistantLogo";
import { ASSISTANTS, assistantOfWord, FETCHABLE, IMPORT_PICK, type ImportFrom, promptFor } from "./assistants";
import { DeepImport, type DeepReady } from "./deep/DeepImport";
import { historySample, museSample } from "./deep/muse-sample";
import { ORIGIN_OF_SERVICE } from "./deep/steps";
import { useHistoryCap } from "./deep/use-history-cap";
import { beforeOf, importStarted, oweBirth, seeBirth, subjectCount } from "./import-birth";
import { ImportChoice } from "./imports/ImportChoice";
import { FileTile, ImportProgress, SourceLogo } from "./imports/ImportProgress";
import { ProviderRow, StepRow, sym } from "./imports/parts";
import { type ProgressButton, progressView } from "./imports/progress-view";
import { afterStart } from "./imports/routes";
import { readImport } from "./noted/import-lines";
import {
  type BringProblem,
  bringProblemWords,
  type ImportRunView,
  importPageView,
  importRunView,
  importSays,
  newImportTold,
  pastImports,
  pastImportsNote,
} from "./noted/import-view";
import { CAN_PICK_FILE, pickText } from "./noted/pick-file";
import type { BringsSource, NotedFrom, NotedImport } from "./noted/source";
import type { PagesSource } from "./pages/source";
import { YOU } from "./types";

/** What only the sample-data build has for this screen: a pretend reply for a dev link, and a pretend way for Sylo to fetch one itself. */
export type ImportExtras = {
  answer: string;
  Fetch?: ComponentType<{ from: ImportFrom; onStart?: () => void; onAnswer: (text: string) => void; autoplay?: boolean }>;
};

/** Sylo can go and get the memories itself: its browser and the Vault are in this build. */
const CAN_FETCH = RELEASE.chat.browser && RELEASE.settings.logins;

type Method = "paste" | "fetch";

/** Which page of Import: the two ways to choose from, the quick one (a prompt and its answer), or the deep one (a full export). */
type Way = "choose" | "quick" | "deep";
/** A way once the person has picked one. */
type Opened = "quick" | "deep";

/** What of an import this app has already felt and said: kept beside the screen, so it outlives the page. */
const told = newImportTold();

/** Opened from onboarding's guide: the way back to it (its label, "Back to Maple"), for the done state and the back button. */
export type ImportGuide = { back: string; onBack: () => void };

/** How many people, places and things the globe draws now, or undefined while its pages are still being read. */
function subjectsNow(globe: PagesSource | undefined): number | undefined {
  const state = globe?.getState();
  return state === undefined || state.loading ? undefined : subjectCount(state.pages);
}

/**
 * Back from Import: to the page a button in another tab sent the person from (Tasks → "Bring it over"), once the page is off Mepedia's stack
 * so that tab stands at its home; else one page back, or the globe when there is nothing to go back to.
 */
function leaveImport() {
  const origin = takeOrigin(Date.now());
  if (router.canGoBack()) router.back();
  else router.replace("/mepedia");
  if (origin !== undefined) router.navigate(origin as Href);
}

export function ImportScreen({
  source,
  pages = false,
  extras,
  guide,
  globe,
}: {
  source: BringsSource;
  pages?: boolean;
  extras?: ImportExtras;
  guide?: ImportGuide;
  /** Mepedia's globe over the notes: an import that gives birth to it plays the moment there (./import-birth). Not inside onboarding. */
  globe?: PagesSource;
}) {
  useLanguageUpdates();
  const { colors, isDark } = useTheme();
  const pageColumn = usePageColumn();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{
    source?: string;
    sample?: string;
    muse?: string;
    y?: string;
    autoplay?: string;
    from?: string;
    method?: string;
    way?: string;
    cap?: string;
  }>();
  const name = useAgentName();
  const now = useNow();
  const state = useSyncExternalStore(source.subscribe, source.getState, source.getState);
  const does = source.does;
  const run = state.importing;
  // a paste sent as a source (a Sylo that takes it): its own progress, then what the source says of the reading (features/chat/paste)
  const sent = useSyncExternalStore(importDesk.subscribe, importDesk.getState, importDesk.getState).imports.findLast((each) => each.surface === "screen");
  // a paste your Sylo turned away is told here, where it can be tried again; one that went through is the Importing view, never a page between
  const progress = guide !== undefined || sent === undefined || run !== undefined ? undefined : progressView(sent);
  const page = importPageView(state, name);
  // dev, in the sample-data build: `?cap=none` is a Sylo that did not say `history_import` (the full history is held, and says to update)
  if (__DEV__ && params.cap === "none") pasteDev.history = "no";
  const cap = useHistoryCap();
  // inside onboarding there is only the quick way; the dev links that name an app, a method or a sample are the quick way's
  const way: Way =
    guide !== undefined
      ? "quick"
      : params.way === "quick" || params.way === "deep"
        ? params.way
        : params.from || params.sample || params.method || params.autoplay || params.source
          ? "quick"
          : "choose";
  const goWay = (next: Opened) => router.push({ pathname: "/mepedia/import", params: { way: next } } as Href);
  // the other way keeps the app being brought in, and does not carry the last try's trouble over to it
  const setWay = (next: Opened) => {
    setProblem(null);
    router.replace({ pathname: "/mepedia/import", params: { way: next, from } } as Href);
  };
  const scrollRef = useRef<ScrollViewInstance>(null);
  const devScroll = useDevScroll(params.y, scrollRef);
  const edge = useScrollEdge();
  const Fetch = CAN_FETCH ? extras?.Fetch : undefined;
  const [from, setFrom] = useState<ImportFrom>(() =>
    IMPORT_PICK.includes(params.from as (typeof IMPORT_PICK)[number]) ? (params.from as ImportFrom) : "ChatGPT",
  );
  const [method, setMethod] = useState<Method>(() => (__DEV__ && Fetch !== undefined && params.method === "fetch" ? "fetch" : "paste"));
  const [fetching, setFetching] = useState(false);
  const [copied, setCopied] = useState(false);
  const { phase: copyPhase, copy: writeCopy } = useCopy();
  const [opened, setOpened] = useState(false);
  // why the last paste or file brought nothing in, said under the way it was tried
  const [problem, setProblem] = useState<{ what: BringProblem; at: "paste" | "file" } | null>(null);
  // the field to paste into by hand: open once the clipboard gave nothing
  const [byHand, setByHand] = useState(false);
  const [typed, setTyped] = useState("");
  // the clipboard or the file chooser is being asked: neither takes a second press meanwhile, also not one that lands before this draws again
  const [asking, setAsking] = useState(false);
  const asks = useRef(false);
  // whether this page is still up when the clipboard or the chooser answers: what they give after it has gone (the session ended while
  // the system asked) is let go, never brought in
  const here = useRef(true);
  // reached from another tab (Tasks' Bring it over) and left by a tab, not by Back: the Mepedia tab goes home, not back to open on Import. A page
  // pushed above it (Remove an import) blurs it too, which is not leaving: only a tab left from Import itself still has it on top.
  const navigation = useNavigation();
  const [fromElsewhere] = useState(() => hasOrigin(Date.now()));
  useEffect(() => {
    if (!fromElsewhere) return;
    return navigation.addListener("blur", () => {
      const state = navigation.getState();
      if (state?.routes[state.index]?.name === "import") navigation.dispatch({ type: "POP_TO_TOP" });
    });
  }, [fromElsewhere, navigation]);
  // Android's own Back from a page a button in another tab sent the person to: the button's page, as the arrow goes, not Mepedia's own page
  // (and a Back past it, into whichever tab is first)
  useEffect(() => {
    if (!fromElsewhere || Platform.OS !== "android" || guide) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!navigation.isFocused()) return false;
      leaveImport();
      return true;
    });
    return () => sub.remove();
  }, [fromElsewhere, guide, navigation]);
  // an origin the person never went Back to (they finished the import, or left some other way) is not for the next visit
  useEffect(() => dropOrigin, []);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const fetchable = Fetch !== undefined && FETCHABLE.includes(from);
  const how: Method = fetchable ? method : "paste";
  const assistant = ASSISTANTS[from];
  const other = from === "Another app";

  // read the list again when this comes to the front, where the last read didn't land (a list that is held is kept current unasked)
  const focused = useScreenFocused();
  useEffect(() => {
    if (focused) void source.refresh();
  }, [focused, source]);

  // when what the page shows last changed by itself (an import started, stopped part-way or ended): a press sooner than a rest after
  // that may have been aimed at the button that was there before
  const mode = run === undefined ? (progress === undefined ? "choose" : `source-${progress.kind}`) : run.kind;
  const movedAt = useRef<number | undefined>(undefined);
  const drawn = useRef(mode);
  useEffect(() => {
    if (drawn.current === mode) return;
    drawn.current = mode;
    movedAt.current = Date.now();
  }, [mode]);
  const takes = () => takesPress(movedAt.current, Date.now());

  /** Why a paste or a file brought nothing in: shown under the way it was tried, felt, and said aloud (iOS; elsewhere the line is an alert). */
  const fail = (what: BringProblem, at: "paste" | "file") => {
    haptic("warning");
    setProblem({ what, at });
    announce(bringProblemWords(what), { assertive: true, shownIn: "alert" });
  };
  /** A paste your Sylo has taken (a quick one or a full history, from any app) goes straight into the Importing view; one it turned away stays here to be tried again. */
  const enterImporting = () => {
    const to = afterStart(importDesk.onScreen());
    if (to !== undefined) router.replace(to);
  };
  /** It all comes in, at once: the text is cut into lines here and handed over whole. */
  const bring = async (text: string, word: NotedFrom, data = false): Promise<void> => {
    // inside onboarding the guide counts what came in from the import it watches (features/onboarding/guide/record.ts): there it stays the way it was
    let way: "takes" | "older" | "away" = guide === undefined ? "takes" : "older";
    if (guide === undefined && !importDesk.takes()) {
      // the connection is on its way back (the phone was away at the file chooser, and its socket with it): it is waited for, because the lines
      // brought in the old way would say this device isn't connected, and a try again would bring them in line by line without being read
      asks.current = true;
      setAsking(true);
      way = await importDesk.ready();
      asks.current = false;
      if (!here.current) return;
      setAsking(false);
    }
    if (way === "away") {
      fail("not_sent", word === "file" ? "file" : "paste");
      return;
    }
    if (guide === undefined && way === "takes") {
      // the person chose this paste or file, so it is `asked`; their Sylo reads it itself, and nothing is cut into lines here
      const started = importDesk.start(text, originOf(word === "file" ? "file" : from), "asked", "screen");
      if (started !== "taken") {
        fail(started === "busy" ? "not_sent" : "nothing", word === "file" ? "file" : "paste");
        return;
      }
      setProblem(null);
      setFetching(false);
      setByHand(false);
      setTyped("");
      enterImporting();
      return;
    }
    const read = readImport(text, { data });
    if (read.kind !== "lines") {
      fail(read.kind === "other_data" ? "other_data" : "nothing", word === "file" ? "file" : "paste");
      return;
    }
    setProblem(null);
    setFetching(false);
    setByHand(false);
    setTyped("");
    // how many subjects the globe had before, so "See them in Mepedia" can tell whether this import gave birth to it
    const before = subjectsNow(globe);
    does.bringIn(read, word);
    const batch = source.getState().importing?.batch;
    if (batch !== undefined) importStarted(batch, before);
  };
  const paste = async () => {
    if (asks.current || !page.can || !takes()) return;
    asks.current = true;
    setAsking(true);
    const got = await Clipboard.getStringAsync().catch(() => "");
    asks.current = false;
    if (!here.current) return;
    setAsking(false);
    if (!got.trim()) {
      fail("no_paste", "paste");
      setByHand(true);
      return;
    }
    await bring(got, assistant.word);
  };
  const choose = async () => {
    if (asks.current || !page.can || !takes()) return;
    asks.current = true;
    setAsking(true);
    const picked = await pickText();
    asks.current = false;
    if (!here.current) return;
    setAsking(false);
    if (picked.kind === "cancelled") return;
    if (picked.kind === "failed") {
      fail(picked.why, "file");
      return;
    }
    await bring(picked.text, "file", picked.data);
  };
  /** The full history, read on this device, goes to your Sylo as a source of its own kind, under the app it came from, which the device is sure of. */
  const startDeep = async (ready: DeepReady): Promise<void> => {
    if (asks.current || !page.can || !takes()) return;
    // a connection that did not say history_import holds Start (deep/gate): nothing is sent
    if (cap === "no") return;
    if (!importDesk.takes(true)) {
      asks.current = true;
      setAsking(true);
      const waited = await importDesk.ready(true);
      asks.current = false;
      if (!here.current) return;
      setAsking(false);
      if (waited !== "takes") {
        fail("not_sent", "file");
        return;
      }
    }
    // the other side's answers are read now, from the same files, and only where the connection takes them (history_replies)
    let answered: string | undefined;
    if (importDesk.takesAnswers() && ready.answered !== undefined) {
      asks.current = true;
      setAsking(true);
      answered = (await ready.answered())?.text;
      asks.current = false;
      if (!here.current) return;
      setAsking(false);
    }
    const started = importDesk.startHistory(ready.history.text, ORIGIN_OF_SERVICE[ready.service], "sure", answered);
    if (started !== "taken") {
      fail(started === "message" ? "nothing" : "not_sent", "file");
      return;
    }
    setProblem(null);
    enterImporting();
  };
  const copy = async () => {
    const landed = await writeCopy(promptFor(from));
    haptic("select");
    setCopied(landed);
  };
  const open = () => {
    if (!takes()) return;
    setOpened(true);
    void openApp(assistant.app, assistant.url);
  };
  const pick = (f: ImportFrom) => {
    if (f === from) return;
    setFrom(f);
    // the prompt on the clipboard is the last one's, and may not be this one's
    setCopied(false);
    setOpened(false);
    setProblem(null);
  };

  // dev, in the sample-data build: `?source=<name>` has a pretend Sylo take the paste as a source (features/chat/paste/dev-source)
  useEffect(() => {
    if (__DEV__) standInSource(params.source);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // dev, in the sample-data build (`extras`): `?sample=1` brings the sample reply straight in (the done state, for shots)
  const sample = __DEV__ && params.sample ? extras?.answer : undefined;
  useEffect(() => {
    if (sample === undefined) return;
    const t = setTimeout(() => void bring(sample, assistant.word), 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // what an import came to is said aloud when it changes (iOS; Android and the web hear the live region), with a tap for how it ended:
  // once for each state it comes to, and not again when this page is opened on an import that has already ended (`told`)
  const view = run === undefined ? undefined : importRunView(run, state, name, { removes: does.removes, pages });
  useEffect(() => {
    if (view === undefined || !told.tells(run)) return;
    if (view.kind === "done") haptic("success");
    if (view.kind === "paused") haptic("warning");
    announce(importSays(view), { assertive: view.kind === "paused", shownIn: "live-region" });
  }, [view, run]);

  const fromField = () => {
    if (page.can && takes()) void bring(typed, assistant.word);
  };
  const remove = (batch: string) => {
    if (takes()) router.push({ pathname: "/mepedia/remove", params: { batch } } as Href);
  };
  const see = () => {
    if (!takes()) return;
    if (guide) {
      // back to the guide, which has counted what came in (features/onboarding/guide/record.ts)
      guide.onBack();
      return;
    }
    if (pages) {
      router.replace(`/mepedia/${YOU}` as Href);
      return;
    }
    // the import gave birth to the globe (or will, once filed): back to the globe, and the moment over it (MepediaScreen's watcher), its
    // outcome let go once the moment has played or been dropped
    if (globe !== undefined && run !== undefined && seeBirth(run, beforeOf(run.batch), subjectsNow(globe)) === "owe") {
      oweBirth({ batch: run.batch, before: beforeOf(run.batch) ?? 0, at: Date.now(), settle: () => does.settleImport() });
      if (router.canGoBack()) router.back();
      else router.replace("/mepedia");
      return;
    }
    // back to the globe, with every note (the ones brought in first, as the newest) in the sheet over it
    does.settleImport();
    if (router.canGoBack()) router.back();
    else router.replace("/mepedia");
    router.push("/notes" as Href);
  };

  /** The buttons of a paste your Sylo turned away. */
  const onProgress = (id: ProgressButton["id"]) => {
    if (sent === undefined || !takes()) return;
    if (id === "again") importDesk.again(sent.importId);
    else importDesk.dismiss(sent.importId);
  };

  const methods: readonly { value: Method; label: string }[] = [
    { value: "paste", label: t`Copy & paste` },
    { value: "fetch", label: t`Let ${name} do it` },
  ];
  // inside onboarding, an earlier import's page (taking it out again) is Mepedia's, open once onboarding is over
  const past = !guide && does.removes && run === undefined ? pastImports(state.lines, now) : [];
  // inside onboarding: the way back to the guide in place of the way to Mepedia, and no page that takes the import out again
  const shown = guide && view ? { ...view, see: view.kind === "done" ? guide.back : undefined, remove: undefined } : view;
  const pastNote = past.length > 0 ? pastImportsNote(state) : undefined;

  // a new scroll view when an import starts or ends: it opens at the top, and the fade with it
  const scrollKey = run === undefined ? (progress === undefined ? "choose" : "going") : run.kind === "done" ? "done" : "going";
  const rewind = edge.rewind;
  useEffect(() => rewind(), [scrollKey, rewind]);

  return (
    <View style={styles.fill}>
      {/* keyboard-aware: the field to paste into by hand sits low on the page, where Android's keyboard would cover it (nothing resizes under it) */}
      <KeyboardAwareScrollView
        key={scrollKey}
        ref={scrollRef as never}
        // the keyboard-aware scroller composes this worklet handler with its own
        onScroll={edge.worklet as never}
        scrollEventThrottle={16}
        {...withEdgeSizes(edge, devScroll)}
        bottomOffset={insets.bottom + 24}
        keyboardShouldPersistTaps="handled"
        style={{ flex: 1, backgroundColor: colors.bg.grouped }}
        contentContainerStyle={[styles.content, { paddingTop: pageTopInset(insets), paddingBottom: insets.bottom + 40 }]}
      >
        <View style={[styles.column, pageColumn]}>
          <PageTop label={t`Back`} onBack={guide ? guide.onBack : leaveImport} title={t`Import memories`} large />

          {progress !== undefined && sent !== undefined ? (
            <ImportProgress view={progress} logo={<SourceLogo origin={sent.from} />} onPress={onProgress} />
          ) : run !== undefined && shown !== undefined ? (
            <Going
              run={run}
              view={shown}
              onResume={() => takes() && does.resumeImport()}
              onStop={() => takes() && does.stopImport()}
              onSee={see}
              onRemove={remove}
              onAgain={() => takes() && does.settleImport()}
              onFileAgain={() => takes() && does.fileImport()}
            />
          ) : (
            <View style={styles.choose}>
              {way === "choose" ? (
                <ImportChoice name={name} onQuick={() => goWay("quick")} onDeep={() => goWay("deep")} />
              ) : (
                <>
                  <Text variant="body" color="secondary">
                    {way === "quick"
                      ? t`Copy the prompt, send it to your other AI, and paste what it answers.`
                      : t`Ask the app for your full export, then choose the file when it arrives.`}
                  </Text>
                  <ProviderRow value={from} onPick={pick} locked={fetching} />
                  {way === "deep" ? (
                    <>
                      <DeepImport
                        key={from}
                        from={from}
                        canStart={page.can && !asking}
                        cap={cap}
                        onStart={(ready) => void startDeep(ready)}
                        onQuick={() => setWay("quick")}
                        sample={__DEV__ ? (params.muse === "1" ? museSample : params.muse === "history" ? historySample : undefined) : undefined}
                        onReady={() => setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 150)}
                      />
                      {problem?.at === "file" ? <ErrorLine text={bringProblemWords(problem.what)} style={styles.problemAlone} /> : null}
                    </>
                  ) : (
                    <>
                      {fetchable && !fetching ? (
                        // two ways, as one switch: the chosen one a raised pill on the track
                        <View style={[styles.track, { backgroundColor: colors.bg.sunken }]} accessibilityRole="radiogroup">
                          {methods.map((m) => {
                            const on = how === m.value;
                            return (
                              <PressableScale
                                key={m.value}
                                onPress={() => setMethod(m.value)}
                                haptic={on ? undefined : "select"}
                                pressScale="pressSmall"
                                accessibilityRole="radio"
                                accessibilityState={{ checked: on }}
                                containerStyle={styles.flex}
                                style={[
                                  styles.segment,
                                  on && { backgroundColor: isDark ? "rgba(255,255,255,0.16)" : colors.bg.surface, boxShadow: "0 1px 3px rgba(0,0,0,0.10)" },
                                ]}
                              >
                                <Text variant="subheadline.strong" numberOfLines={1} style={{ color: on ? colors.text.primary : colors.text.secondary }}>
                                  {m.label}
                                </Text>
                              </PressableScale>
                            );
                          })}
                        </View>
                      ) : null}

                      {how === "fetch" && Fetch !== undefined ? (
                        <Fetch
                          key={from}
                          from={from}
                          onStart={() => setFetching(true)}
                          onAnswer={(text) => void bring(text, assistant.word)}
                          autoplay={__DEV__ && params.autoplay === "fetch"}
                        />
                      ) : (
                        <View style={styles.ways}>
                          <View style={[styles.card, { backgroundColor: colors.bg.surface }]}>
                            <StepRow
                              n={1}
                              done={copied}
                              title={t`Copy the prompt`}
                              line={from === "Hermes" ? t`Written for Hermes: it reads its own memory files and past sessions` : undefined}
                              action={{ label: copyLabel(copied ? "copied" : copyPhase, t`Copy`), onPress: () => void copy(), done: copied }}
                            />
                            <View style={[styles.hairline, { backgroundColor: colors.separator }]} />
                            <StepRow
                              n={2}
                              done={opened}
                              title={other ? t`Send it in that app` : from === "Hermes" ? t`Send it to Hermes` : t`Send it in ${from}`}
                              line={from === "Hermes" ? t`In its terminal, its desktop app or a chat app: wherever you use it` : undefined}
                              action={assistant.url ? { label: t`Open`, onPress: open, external: true } : undefined}
                            />
                            <View style={[styles.hairline, { backgroundColor: colors.separator }]} />
                            <StepRow
                              n={3}
                              title={t`Paste its reply`}
                              action={{
                                label: t`Paste`,
                                onPress: () => void paste(),
                                primary: true,
                                disabled: !page.can || asking,
                                hint: t`Brings in everything in the reply you copied, at once`,
                              }}
                            />
                            {problem?.at === "paste" ? <ErrorLine text={bringProblemWords(problem.what)} style={styles.problem} /> : null}
                            {byHand ? (
                              <View style={styles.byHand}>
                                <TextInput
                                  value={typed}
                                  onChangeText={setTyped}
                                  multiline
                                  placeholder={t`Paste the reply here`}
                                  placeholderTextColor={colors.text.tertiary}
                                  accessibilityLabel={t`The reply, pasted here`}
                                  accessibilityHint={t`Everything in it is brought in when you press Bring it in`}
                                  selectionColor={colors.accent.solid}
                                  autoCorrect={false}
                                  autoCapitalize="none"
                                  spellCheck={false}
                                  style={[typeScale.body, styles.field, { color: colors.text.primary, backgroundColor: colors.bg.sunken }]}
                                />
                                <Button
                                  label={t`Bring it in`}
                                  disabled={!page.can || typed.trim() === ""}
                                  onPress={fromField}
                                  accessibilityHint={t`Brings in everything in the field, at once`}
                                />
                              </View>
                            ) : null}
                          </View>
                          {CAN_PICK_FILE ? (
                            <View style={[styles.card, { backgroundColor: colors.bg.surface }]}>
                              <StepRow
                                symbol={sym("doc.text", "description")}
                                title={t`Bring in a file`}
                                line={t`A text or Markdown file, one thing on each line`}
                                action={{
                                  label: t`Choose`,
                                  onPress: () => void choose(),
                                  disabled: !page.can || asking,
                                  hint: t`Opens your files. Everything in the file you choose is brought in, at once`,
                                }}
                              />
                            </View>
                          ) : null}
                          {problem?.at === "file" ? <ErrorLine text={bringProblemWords(problem.what)} style={styles.problemAlone} /> : null}
                          {page.cant ? (
                            <View style={styles.cant}>
                              <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite" aria-live="polite" style={styles.flex}>
                                {page.cant}
                              </Text>
                              {page.again ? (
                                <Button variant="secondary" label={page.again} block={false} haptic="select" onPress={() => void source.refresh()} />
                              ) : null}
                            </View>
                          ) : null}
                          <View style={styles.print}>
                            {(pages ? page.print.slice(0, 1) : page.print).map((line) => (
                              <Text key={line} variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out">
                                {lastWordsTogether(line)}
                              </Text>
                            ))}
                            {pages ? null : (
                              <>
                                <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out">
                                  {lastWordsTogether(page.disclosure.line)}
                                </Text>
                                {/* inside onboarding Settings isn't open yet: the line stands (Consent named who gets what), the link waits */}
                                {guide ? null : (
                                  <PressableScale
                                    onPress={() => takes() && openSettingsPage("ai-data")}
                                    haptic="select"
                                    pressScale="pressSmall"
                                    accessibilityRole="link"
                                    accessibilityLabel={page.disclosure.link}
                                    style={styles.link}
                                  >
                                    <Text variant="footnote" style={{ color: colors.text.link }}>
                                      {page.disclosure.link}
                                    </Text>
                                    <SymbolView name={sym("chevron.forward", "chevron_right")} size={10} weight="semibold" tintColor={colors.text.link} />
                                  </PressableScale>
                                )}
                              </>
                            )}
                          </View>
                        </View>
                      )}
                    </>
                  )}
                </>
              )}

              {way !== "deep" && past.length > 0 ? (
                <View style={styles.past}>
                  <Text variant="footnote" color="secondary" accessibilityRole="header" style={styles.pastTitle}>
                    <Trans>Brought in before</Trans>
                  </Text>
                  <View style={[styles.card, { backgroundColor: colors.bg.surface }]}>
                    {past.map((each, i) => (
                      <View key={each.batch}>
                        {i > 0 ? <View style={[styles.hairline, styles.hairlineFlush, { backgroundColor: colors.separator }]} /> : null}
                        <PressableScale
                          onPress={() => remove(each.batch)}
                          haptic="select"
                          pressScale="pressLarge"
                          accessibilityRole="link"
                          accessibilityLabel={each.label}
                          accessibilityHint={t`Opens a page that asks before removing them`}
                          style={styles.pastRow}
                        >
                          <View style={styles.flex}>
                            <Text variant="body">{each.title}</Text>
                            <Text variant="footnote" color="secondary" style={styles.tabular}>
                              {each.detail}
                            </Text>
                          </View>
                          <SymbolView name={sym("chevron.forward", "chevron_right")} size={13} weight="semibold" tintColor={colors.text.tertiary} />
                        </PressableScale>
                      </View>
                    ))}
                  </View>
                  {pastNote ? (
                    <Text variant="footnote" color="tertiary" style={styles.pastNote}>
                      {pastNote}
                    </Text>
                  ) : null}
                </View>
              ) : null}
            </View>
          )}
        </View>
      </KeyboardAwareScrollView>
      <ScrollEdge progress={edge.progress} color={colors.bg.grouped} />
    </View>
  );
}

/** The assistant an import's word names, for its logo. */
function assistantOf(word: NotedFrom): ImportFrom | undefined {
  return assistantOfWord(word);
}

/**
 * An import on its way, stopped part-way, or ended: where it came from, what your Sylo has said of it so far, and what can be done next.
 * The lines themselves are never drawn.
 */
function Going({
  run,
  view,
  onResume,
  onStop,
  onSee,
  onRemove,
  onAgain,
  onFileAgain,
}: {
  run: NotedImport;
  view: ImportRunView;
  onResume: () => void;
  onStop: () => void;
  onSee: () => void;
  onRemove: (batch: string) => void;
  onAgain: () => void;
  onFileAgain: () => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const logo = assistantOf(run.from);
  const mark =
    view.kind === "done"
      ? { symbol: sym("checkmark", "check"), ground: colors.status.successSolid }
      : view.kind === "paused"
        ? { symbol: sym("pause.fill", "pause"), ground: colors.text.secondary }
        : undefined;
  // nothing here arrives by an animation: what an import came to is on screen the moment it is known, whatever the frames are doing
  return (
    <View style={styles.done}>
      <View style={styles.doneLogo}>
        {logo ? <AssistantLogo from={logo} size={72} /> : <FileTile size={72} />}
        {mark ? (
          <View style={[styles.badge, { backgroundColor: mark.ground, borderColor: colors.bg.grouped }]}>
            <SymbolView name={mark.symbol} size={13} weight="bold" tintColor="#FFFFFF" />
          </View>
        ) : null}
      </View>
      <View style={styles.doneWords}>
        <Text variant="title.2" align="center" accessibilityRole="header" accessibilityLiveRegion="polite" aria-live="polite" style={styles.tabular}>
          {lastWordsTogether(view.title)}
        </Text>
        {view.body.map((line) => (
          <Text key={line} variant="subheadline" color="secondary" align="center" lineBreakStrategyIOS="push-out" style={styles.tabular}>
            {lastWordsTogether(line)}
          </Text>
        ))}
      </View>
      {view.kind === "sending" || view.filing ? <ActivityIndicator size="small" color={colors.text.secondary} accessible={false} /> : null}
      <View style={styles.doneButtons}>
        {view.resume ? (
          <>
            <Button
              label={view.resume.label}
              disabled={view.resume.disabled}
              onPress={onResume}
              accessibilityHint={t`Sends the lines not yet brought in. A line already kept isn’t kept twice.`}
            />
            {view.resume.cant ? (
              <Text variant="footnote" color="tertiary" align="center">
                {view.resume.cant}
              </Text>
            ) : null}
          </>
        ) : null}
        {view.stop ? <Button variant="secondary" label={view.stop.label} haptic="select" onPress={onStop} accessibilityHint={view.stop.hint} /> : null}
        {view.see ? <Button label={view.see} onPress={onSee} /> : null}
        {view.fileAgain ? (
          <Button variant="secondary" label={view.fileAgain.label} haptic="select" onPress={onFileAgain} accessibilityHint={view.fileAgain.hint} />
        ) : null}
        {view.remove ? (
          <Button
            variant="secondary"
            label={view.remove.label}
            haptic="select"
            onPress={() => view.remove && onRemove(view.remove.batch)}
            accessibilityHint={view.remove.hint}
          />
        ) : null}
        {view.again ? <Button variant="ghost" label={view.again} haptic="select" onPress={onAgain} /> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingHorizontal: layout.gutter.compact, paddingTop: 12 },
  column: { width: "100%", alignSelf: "center" },
  fill: { flex: 1 },
  choose: { gap: 24, marginTop: 4 },
  ways: { gap: 12 },

  track: { flexDirection: "row", padding: 3, borderRadius: radius.full, borderCurve: "continuous" },
  segment: { minHeight: 36, alignItems: "center", justifyContent: "center", paddingHorizontal: 10, borderRadius: radius.full, borderCurve: "continuous" },
  card: { borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden" },
  hairline: { height: StyleSheet.hairlineWidth, marginStart: 56 },
  hairlineFlush: { marginStart: 16 },
  byHand: { paddingHorizontal: 16, paddingBottom: 16, gap: 10 },
  problem: { marginTop: 0, marginBottom: 12 },
  problemAlone: { marginHorizontal: 4, marginTop: 0 },
  field: {
    alignSelf: "stretch",
    minHeight: 96,
    maxHeight: 220,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 12,
    borderRadius: radius.row,
    borderCurve: "continuous",
    textAlignVertical: "top",
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null),
  },
  print: { gap: 6, paddingHorizontal: 4 },
  cant: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 4 },
  // words alone, in a 44 pt target
  link: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: layout.hit, alignSelf: "flex-start" },

  past: { marginTop: 4 },
  pastTitle: { marginBottom: 8, paddingHorizontal: 4 },
  pastRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 60, paddingHorizontal: 16, paddingVertical: 10 },
  pastNote: { marginTop: 8, paddingHorizontal: 4 },

  done: { alignItems: "center", gap: 20, marginTop: 40 },
  doneLogo: { width: 72, height: 72 },
  badge: { position: "absolute", end: -8, bottom: -8, width: 28, height: 28, borderRadius: 14, borderWidth: 3, alignItems: "center", justifyContent: "center" },
  doneWords: { gap: 6, paddingHorizontal: 12 },
  doneButtons: { alignSelf: "stretch", gap: 6, marginTop: 8 },
  tabular: { fontVariant: ["tabular-nums"] },
});
