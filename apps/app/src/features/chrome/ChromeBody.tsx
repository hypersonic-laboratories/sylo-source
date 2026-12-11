/**
 * What a person does for each stage of Sylo in Chrome, as one block the setup step and the Settings dialog both draw (the heading and the
 * Skip or Done button are the page's own):
 *
 *   Chrome isn't here   Get Chrome
 *   Not added           why it matters in three lines, then Add to Chrome (the store page); by hand where a build has no store page
 *   Added               the three steps with where it stands: added, open Chrome, approve here. The Mac sees the extension in Chrome by itself
 *                       (`found`), and the extension asks by itself, so there is no code; if Chrome shows one anyway, it is typed here
 *   Not connected       open Chrome with Sylo on
 *   Connected           which Chrome, and the one thing that looks odd
 */
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { openSystem } from "@/core/links/open-url";
import { isChromeOffer } from "@/core/pairing/approver";
import { useApprovePairing } from "@/core/pairing/use-pairing";
import { handsAskingWords } from "@/core/pairing/words";
import { copyLabel, copyRoom } from "@/core/platform/copy-feedback";
import { useCopy } from "@/core/platform/use-copy";
import { useTheme } from "@/design";
import { StepList } from "@/features/onboarding/where/parts";
import { ApprovalSheet } from "@/features/pairing/ApprovalSheet";
import { Ended, TypeCode, Waiting } from "@/features/pairing/parts";
import { useSession } from "@/session/session";
import { sentenceCase, useAgentName } from "@/state/onboarding";
import { Button, lastWordsTogether, Text } from "@/ui";

import { GET_CHROME_URL, installOf } from "./model";
import { type ChromeLink, haveChrome, saidAdded, useLookForExtension } from "./use-chrome";
import { CHROME } from "./words";

/** The words over the block: a heading and the line under it, for the stage. */
export function chromeHeading(stage: ChromeLink["stage"], name: string, found = false, asks = true): { title: string; lede: string } {
  switch (stage) {
    case "no-chrome":
      return { title: CHROME.noChrome.title, lede: CHROME.noChrome.line };
    case "add":
      return { title: CHROME.title, lede: CHROME.lede(name) };
    case "waiting":
      return !asks ? CHROME.waiting.code : found ? CHROME.waiting.found : { title: CHROME.waiting.title, lede: CHROME.waiting.lede };
    case "away":
      return { title: CHROME.away.title, lede: CHROME.away.line(sentenceCase(name)) };
    case "connected":
      return { title: CHROME.connected.title, lede: "" };
  }
}

export function ChromeBody({ link, align = "start" }: { link: ChromeLink; align?: "start" | "center" }) {
  const text = align === "center" ? styles.center : undefined;
  // Chrome to get, the extension to add, or added and waiting for its ask: the Mac is asked every few seconds what is there now
  useLookForExtension(link.stage === "no-chrome" || link.stage === "add" || link.stage === "waiting");
  switch (link.stage) {
    case "no-chrome":
      return (
        <View style={styles.stack}>
          <Button label={CHROME.noChrome.go} onPress={() => void openSystem(GET_CHROME_URL)} />
          {/* Chrome Beta, Canary or Chromium aren't on the Mac's list: the person's word goes on */}
          <Button label={CHROME.noChrome.have} variant="ghost" onPress={haveChrome} />
        </View>
      );
    case "add":
      return <Add text={text} folder={link.folder} asks={link.asks} elsewhere={link.elsewhere} />;
    case "waiting":
      return <Code text={text} link={link} />;
    case "away":
      return null;
    case "connected":
      return (
        <View style={styles.stack}>
          <Text variant="body" color="secondary" style={text}>
            {lastWordsTogether(CHROME.connected.line(link.name))}
          </Text>
          <Text variant="footnote" color="secondary" style={text}>
            {lastWordsTogether(CHROME.connected.bar)}
          </Text>
        </View>
      );
  }
}

/** Not added yet: where the extension comes from, and the one button. Says whether it is a store page or a hand-made add. */
function Add({ text, folder, asks, elsewhere }: { text: object | undefined; folder: string | undefined; asks: boolean; elsewhere: ChromeLink["elsewhere"] }) {
  const how = installOf();
  const { phase: addressPhase, copy: copyAddress } = useCopy();
  const { phase: folderPhase, copy: copyPath } = useCopy();
  if (how.kind === "store") {
    return (
      <View style={styles.stack}>
        <Why />
        {elsewhere === undefined ? null : (
          <Text variant="footnote" color="secondary" style={text}>
            {lastWordsTogether(CHROME.elsewhere(elsewhere.name))}
          </Text>
        )}
        <Button
          label={CHROME.store.go}
          onPress={() => {
            void openSystem(how.url);
            saidAdded();
          }}
        />
        <Text variant="footnote" color="secondary" style={text}>
          {lastWordsTogether(CHROME.store.which)}
        </Text>
        <Text variant="footnote" color="secondary" style={text}>
          {lastWordsTogether(asks ? CHROME.store.after : CHROME.store.afterCode)}
        </Text>
        <Text variant="footnote" color="secondary" style={text}>
          {lastWordsTogether(CHROME.store.off)}
        </Text>
      </View>
    );
  }
  const copy = () => copyAddress(CHROME.chromeUrl);
  const steps = folder === undefined ? CHROME.unpacked.steps : CHROME.unpacked.stepsHere;
  // The folder's path is said once, here, and only on the by-hand route; a Chrome Web Store add never reaches it.
  const copyFolder = () => {
    if (folder !== undefined) void copyPath(folder);
  };
  return (
    <View style={styles.stack}>
      <Text variant="body" color="secondary" style={text}>
        {lastWordsTogether(CHROME.unpacked.which)}
      </Text>
      <StepList numbered steps={steps.map((line) => ({ line, state: "next" as const }))} />
      {folder === undefined ? null : (
        <View style={styles.stack}>
          <Text variant="body" selectable style={text}>
            {folder}
          </Text>
          <Text variant="footnote" color="secondary" style={text}>
            {lastWordsTogether(CHROME.unpacked.folder)}
          </Text>
          <Button
            label={copyLabel(folderPhase, CHROME.unpacked.copyFolder)}
            swap={copyRoom(CHROME.unpacked.copyFolder)}
            variant="secondary"
            onPress={copyFolder}
          />
        </View>
      )}
      <Button label={copyLabel(addressPhase, CHROME.copy)} swap={copyRoom(CHROME.copy)} variant="secondary" onPress={() => void copy()} />
      <Button label={CHROME.unpacked.go} onPress={() => saidAdded()} />
    </View>
  );
}

/** Why Sylo in Chrome matters, one idea to a line: it is what invites the person to add it. */
function Why() {
  const { colors } = useTheme();
  const name = useAgentName();
  const rows: readonly { readonly glyph: SymbolViewProps["name"]; readonly line: string }[] = [
    { glyph: { ios: "person.crop.circle", android: "account_circle", web: "account_circle" }, line: sentenceCase(CHROME.why.signedIn(name)) },
    { glyph: { ios: "checkmark.shield", android: "verified_user", web: "verified_user" }, line: CHROME.why.blocked },
    { glyph: { ios: "hand.raised.fill", android: "back_hand", web: "back_hand" }, line: CHROME.why.waits },
  ];
  return (
    <View style={styles.why} accessibilityRole="list">
      {rows.map(({ glyph, line }) => (
        <View key={line} style={styles.whyRow} accessible accessibilityLabel={line}>
          <View style={[styles.whyPlate, { backgroundColor: colors.bg.sunken }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <SymbolView name={glyph} size={18} weight="regular" tintColor={colors.text.primary} />
          </View>
          <Text variant="subheadline" style={styles.whyLine}>
            {lastWordsTogether(line)}
          </Text>
        </View>
      ))}
    </View>
  );
}

/**
 * Added: where it stands in three steps. The Mac sees the extension in Chrome by itself, and the extension asks by itself, handing the app its
 * code, so the sheet that opens is the one a phone shows and nothing is typed. Only when Chrome shows a code instead (the app was closed, or this is
 * another Chromium browser) is there a field, so a QR is never scanned on the computer it is on.
 */
function Code({ text, link }: { text: object | undefined; link: ChromeLink }) {
  const { forced, found, look, asks } = link;
  const state = useApprovePairing(
    useSession((s) => s.pairing),
    "type",
  );
  // a code that is not Sylo in Chrome's (a new phone's, a web login's) is declined here, and said so: this page approves nothing else
  const foreign = state.asking !== undefined && !isChromeOffer(state.asking);
  const [refused, setRefused] = useState(false);
  const { step, decline } = state;
  useEffect(() => {
    if (foreign && step === "asking") {
      setRefused(true);
      decline();
    }
  }, [foreign, step, decline]);
  const again = () => {
    setRefused(false);
    state.retry();
  };
  if (forced && look === "asking") {
    // dev: the sheet the extension's ask opens, on sample words
    const sample = { step: "asking", length: "mine", words: handsAskingWords("Studio Mac", undefined, true) } as const;
    return <ApprovalSheet view={sample} onApprove={() => undefined} onDecline={() => undefined} onDone={() => undefined} embedded />;
  }
  if (refused) {
    return <Ended line={CHROME.foreign.line} onRetry={again} onLeave={() => saidAdded(false)} />;
  }
  const sheet = state.asking?.kind === "browser" && ["asking", "approving", "adding", "added", "ended"].includes(step);
  if (sheet && !foreign) {
    const view = {
      step,
      length: state.length,
      ...(state.computer === undefined ? {} : { computer: state.computer }),
      problem: state.problem,
      ended: state.ended,
      ...(state.words && "done" in state.words ? { words: state.words } : {}),
    };
    return (
      <ApprovalSheet
        view={view}
        onChoose={state.choose}
        onName={state.nameComputer}
        onApprove={state.approve}
        onDecline={state.decline}
        onDone={state.retry}
        embedded
      />
    );
  }
  if (step === "ended") return <Ended line={state.ended?.line ?? ""} onRetry={state.retry} onLeave={() => saidAdded(false)} />;
  if (step === "finding") return <Waiting line={CHROME.checking} />;
  const steps = CHROME.waiting.steps;
  return (
    <View style={styles.stack}>
      <StepList
        steps={
          asks
            ? [
                found ? { line: steps.added, state: "done" } : { line: steps.add, state: "now" },
                { line: steps.open, state: found ? "now" : "next", sub: steps.openSub },
                { line: steps.approve, state: "next", sub: steps.approveSub },
              ]
            : [
                { line: steps.added, state: "done" },
                { line: steps.click, state: "now" },
                { line: steps.type, state: "next", sub: steps.approveSub },
              ]
        }
      />
      {state.isAvailable || forced ? null : (
        <Text variant="body" color="secondary" style={text}>
          {lastWordsTogether(CHROME.signIn)}
        </Text>
      )}
      {/* the steps are guidance, never a gate: the code can be typed at any time */}
      <View style={styles.stack}>
        <Text variant="footnote" color="secondary" style={text}>
          {lastWordsTogether(asks ? CHROME.code.ask : CHROME.code.line)}
        </Text>
        <TypeCode typed={state.typed} problem={state.typedProblem} onType={state.setTyped} onSubmit={state.submit} focus={!asks} />
      </View>
      {found ? null : (
        <>
          <Text variant="footnote" color="secondary" style={text}>
            {lastWordsTogether(CHROME.store.off)}
          </Text>
          <Button label={CHROME.waiting.notYet} variant="ghost" onPress={() => saidAdded(false)} />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 16 },
  center: { textAlign: "center" },
  why: { gap: 12 },
  whyRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  whyPlate: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  whyLine: { flex: 1 },
});
