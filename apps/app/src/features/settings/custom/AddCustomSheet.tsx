/**
 * Add a custom connector (Settings → Connectors → Connected → "Add a custom connector", or "Connect another account" on a server's page): a sheet on the
 * phone, a dialog on a wide window, one step at a time.
 *
 *   Address        one field, https only; Continue waits until it parses
 *   Looking        a spinner while your Sylo looks at the address; Cancel
 *   Review         title, the endpoint's host, the host you sign in at, where it runs, who asked, the tools known so far; Connect, Cancel
 *   Signing in     the server's own page is open (Cancel); then your Sylo finishes
 *   Connected      the tool count; Done
 *   Not connected  what went wrong in a line, and Try again
 *
 * - Nothing is added until Connect is pressed here: a proposal from a page or a task only gets this far. Server text is plain, cut text.
 * - Another account of a server starts at Review (`?server=`), from the records the device holds.
 *
 * Dev (the sample-data build): /settings/custom-add?step=url|filled|looking|review|signing|connected|failed&code=not_mcp (the sample source plays the server).
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, StyleSheet, View } from "react-native";
import { haptic, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DeclineButton, Field, lastWordsTogether, Text, useSheetClose } from "@/ui";
import { SettingsDialog } from "../shell/dialog";
import {
  type CustomProposal,
  failureWords,
  hostOf,
  parseUrl,
  plain,
  proposedByWords,
  runsWords,
  TITLE_CUT,
  toolsCount,
  usableWords,
} from "./custom-connectors";
import type { ConnectPhase, ConnectTarget } from "./custom-source";
import { useCustomSource, useCustomState } from "./use-custom";

export const CUSTOM_PAGE = "/settings/connectors" as const;

type Step =
  | { step: "url"; text: string }
  | { step: "looking"; text: string }
  | { step: "review"; proposal: CustomProposal; target: ConnectTarget; again: boolean }
  | { step: "signing"; title: string; phase: ConnectPhase }
  | { step: "connected"; title: string; tools: number }
  | { step: "failed"; code: string; back: Step };

const SAMPLE_PROPOSAL: CustomProposal = {
  proposalId: "p0",
  title: "Acme Docs",
  endpointHost: "mcp.acme.example.com",
  authHost: "login.acme.example.com",
  runs: "sylo",
  tools: 6,
  toolNames: ["search_docs", "get_page", "list_spaces", "create_page", "update_page", "delete_page"],
  by: "person",
  expires: 0,
};

function startOf(params: { step?: string; code?: string }): Step {
  const url: Step = { step: "url", text: params.step === undefined ? "" : "https://mcp.acme.example.com/mcp" };
  switch (params.step) {
    case "filled":
      return { step: "url", text: "https://mcp.acme.example.com/mcp" };
    case "looking":
      return { step: "looking", text: "https://mcp.acme.example.com/mcp" };
    case "review":
      return { step: "review", proposal: SAMPLE_PROPOSAL, target: { proposalId: "p0" }, again: false };
    case "signing":
      return { step: "signing", title: SAMPLE_PROPOSAL.title, phase: "browser" };
    case "connected":
      return { step: "connected", title: SAMPLE_PROPOSAL.title, tools: 6 };
    case "failed":
      return { step: "failed", code: params.code ?? "not_mcp", back: url };
    default:
      return { step: "url", text: "" };
  }
}

export function AddCustomSheet() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ step?: string; code?: string; server?: string }>();
  const source = useCustomSource();
  const state = useCustomState(source);
  const { leaving, close } = useSheetClose(CUSTOM_PAGE);
  const [now, setNow] = useState<Step>(() => startOf(params));
  const probing = useRef<AbortController | undefined>(undefined);
  const connecting = useRef(false);
  // another account of a server the device holds starts at Review
  const known = typeof params.server === "string" ? state.servers.find((s) => s.server === params.server) : undefined;
  const started = useRef(false);
  useEffect(() => {
    if (started.current || known === undefined) return;
    started.current = true;
    setNow({
      step: "review",
      again: true,
      target: { server: known.server },
      proposal: {
        proposalId: "",
        title: known.title,
        endpointHost: known.host,
        ...(known.authHost === undefined ? {} : { authHost: known.authHost }),
        runs: "sylo",
        tools: known.tools.length,
        toolNames: known.tools.slice(0, 8).map((tool) => tool.name),
        by: known.added.by,
        ...(known.added.source === undefined ? {} : { source: known.added.source }),
        expires: 0,
      },
    });
  }, [known]);
  // the safer answer has focus first on the web
  useEffect(() => () => probing.current?.abort(), []);

  const answer = (): void => {
    probing.current?.abort();
    if (connecting.current) source.cancel();
    close();
  };

  const look = async (text: string) => {
    const parsed = parseUrl(text);
    if (!parsed.ok) return;
    const control = new AbortController();
    probing.current = control;
    setNow({ step: "looking", text });
    const end = await source.probe(parsed.url, control.signal);
    if (control.signal.aborted) return;
    if (end.ok) setNow({ step: "review", proposal: end.proposal, target: { proposalId: end.proposal.proposalId }, again: false });
    else setNow({ step: "failed", code: end.code, back: { step: "url", text } });
  };

  const connect = (review: Extract<Step, { step: "review" }>) => {
    if (connecting.current) return;
    connecting.current = true;
    haptic("select");
    const title = plain(review.proposal.title, TITLE_CUT);
    setNow({ step: "signing", title, phase: "preparing" });
    void source
      .connect(review.target, (phase) => setNow((was) => (was.step === "signing" ? { ...was, phase } : was)))
      .then((end) => {
        connecting.current = false;
        if (end.kind === "connected") {
          haptic("success");
          setNow({ step: "connected", title, tools: end.tools });
        } else setNow({ step: "failed", code: end.code, back: review });
      });
  };

  return (
    <SettingsDialog label={t`Add a custom connector`} leaving={leaving} onDismiss={answer} glide>
      <View style={styles.body}>
        {now.step === "url" ? (
          <UrlStep text={now.text} onText={(text) => setNow({ step: "url", text })} onGo={() => void look(now.text)} onCancel={answer} />
        ) : null}
        {now.step === "looking" ? (
          <Looking
            host={parseUrl(now.text).ok ? hostOf(now.text) : undefined}
            onCancel={() => (probing.current?.abort(), setNow({ step: "url", text: now.text }))}
          />
        ) : null}
        {now.step === "review" ? <Review review={now} onConnect={() => connect(now)} onCancel={answer} /> : null}
        {now.step === "signing" ? <Signing title={now.title} phase={now.phase} onCancel={answer} /> : null}
        {now.step === "connected" ? <Connected title={now.title} tools={now.tools} onDone={() => close()} /> : null}
        {now.step === "failed" ? <Failed code={now.code} onAgain={() => setNow(now.back)} onCancel={() => close()} /> : null}
      </View>
    </SettingsDialog>
  );
}

function UrlStep({ text, onText, onGo, onCancel }: { text: string; onText: (text: string) => void; onGo: () => void; onCancel: () => void }) {
  const ok = parseUrl(text).ok;
  return (
    <>
      <Text variant="title.1" accessibilityRole="header">
        <Trans>Add a custom connector</Trans>
      </Text>
      <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out">
        <Trans>Paste the address of an MCP server. Your Sylo looks at it first, and connects nothing until you say so.</Trans>
      </Text>
      <Field
        label={t`Server address`}
        value={text}
        onChangeText={onText}
        placeholder="https://"
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        returnKeyType="go"
        onSubmitEditing={() => ok && onGo()}
        {...(Platform.OS === "web" ? { autoFocus: true } : {})}
      />
      <View style={styles.actions}>
        <Button label={t`Continue`} onPress={onGo} disabled={!ok} testID="custom-continue" />
        <DeclineButton label={t`Cancel`} onPress={onCancel} />
      </View>
    </>
  );
}

function Looking({ host, onCancel }: { host: string | undefined; onCancel: () => void }) {
  const { colors } = useTheme();
  return (
    <>
      <View style={styles.centre}>
        <ActivityIndicator color={colors.text.secondary} />
        <Text variant="headline" accessibilityLiveRegion="polite">
          <Trans>Looking</Trans>
        </Text>
        {host ? (
          <Text variant="body" color="secondary" wholeWords>
            {host}
          </Text>
        ) : null}
      </View>
      <View style={styles.actions}>
        <DeclineButton label={t`Cancel`} onPress={onCancel} />
      </View>
    </>
  );
}

function Fact({ name, value }: { name: string; value: string }) {
  return (
    <View style={styles.fact}>
      <Text variant="footnote" color="secondary">
        {name}
      </Text>
      <Text variant="body" wholeWords>
        {value}
      </Text>
    </View>
  );
}

function Review({ review, onConnect, onCancel }: { review: Extract<Step, { step: "review" }>; onConnect: () => void; onCancel: () => void }) {
  const p = review.proposal;
  const title = plain(p.title, TITLE_CUT);
  const names = p.toolNames.map((n) => plain(n, 40)).join(", ");
  return (
    <>
      <Text variant="title.1" accessibilityRole="header">
        {review.again ? t`Connect another account of ${title}` : t`Connect ${title}?`}
      </Text>
      <Text variant="body" color="secondary">
        {proposedByWords(p)}
      </Text>
      <View style={styles.facts}>
        <Fact name={t`Server`} value={plain(p.endpointHost, 80)} />
        {p.authHost !== undefined ? <Fact name={t`You sign in at`} value={plain(p.authHost, 80)} /> : null}
        <Fact name={t`Runs on`} value={runsWords(p.runs)} />
        {p.tools > 0 ? (
          <Fact name={t`Tools`} value={names === "" ? toolsCount(p.tools) : `${toolsCount(p.tools)}: ${names}${p.tools > p.toolNames.length ? "…" : ""}`} />
        ) : null}
      </View>
      <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out">
        {lastWordsTogether(t`Everything the server says about itself is shown as plain text. Nothing is added until you press Connect.`)}
      </Text>
      <View style={styles.actions}>
        <Button label={t`Connect`} onPress={onConnect} testID="custom-connect" />
        <DeclineButton label={t`Cancel`} onPress={onCancel} />
      </View>
    </>
  );
}

function Signing({ title, phase, onCancel }: { title: string; phase: ConnectPhase; onCancel: () => void }) {
  const { colors } = useTheme();
  const line =
    phase === "browser"
      ? t`Finish signing in on the page that opened.`
      : phase === "connecting"
        ? t`Your Sylo is finishing the connection.`
        : t`Getting ready.`;
  return (
    <>
      <View style={styles.centre}>
        <ActivityIndicator color={colors.text.secondary} />
        <Text variant="headline" accessibilityLiveRegion="polite">
          {t`Connecting ${title}`}
        </Text>
        <Text variant="body" color="secondary" style={styles.centred}>
          {line}
        </Text>
      </View>
      <View style={styles.actions}>
        <DeclineButton label={t`Cancel`} onPress={onCancel} />
      </View>
    </>
  );
}

function Connected({ title, tools, onDone }: { title: string; tools: number; onDone: () => void }) {
  return (
    <>
      <View style={styles.centre}>
        <Text variant="title.1" accessibilityRole="header" accessibilityLiveRegion="polite">
          {t`${title} is connected`}
        </Text>
        <Text variant="body" color="secondary">
          {usableWords(tools)}
        </Text>
      </View>
      <View style={styles.actions}>
        <Button label={t`Done`} onPress={onDone} testID="custom-done" />
      </View>
    </>
  );
}

function Failed({ code, onAgain, onCancel }: { code: string; onAgain: () => void; onCancel: () => void }) {
  const words = failureWords(code);
  return (
    <>
      <Text variant="title.1" accessibilityRole="header">
        <Trans>Could not connect</Trans>
      </Text>
      <Text variant="body" color="secondary" accessibilityLiveRegion="polite">
        {words.line}
      </Text>
      <View style={styles.actions}>
        {words.retry ? <Button label={t`Try again`} onPress={onAgain} testID="custom-again" /> : null}
        <DeclineButton label={words.retry ? t`Cancel` : t`Close`} onPress={onCancel} />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  body: { gap: 12 },
  actions: { gap: 10, marginTop: 4 },
  centre: { alignItems: "center", gap: 8, paddingVertical: 12 },
  centred: { textAlign: "center" },
  facts: { gap: 10 },
  fact: { gap: 2 },
});
