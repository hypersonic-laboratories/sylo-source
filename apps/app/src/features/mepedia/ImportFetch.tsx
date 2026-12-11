/**
 * Import memories, the way Sylo does it for you: Sylo opens the other assistant in its own browser,
 * signs in with the login you keep in the Vault, asks it the export prompt, and brings the answer
 * back; ImportScreen takes it all in from `onAnswer`.
 *
 *   <ImportFetch from="ChatGPT" onAnswer={(text) => …} />
 *
 *   ready      the login it will use · Get my memories · a line on the other app's terms
 *   no login   Add your ChatGPT login (Add a login, the site filled in)
 *   fetching   the live browser (the chat's sketch) and what it's doing, in a line
 *
 * Honest about what it is: signing in for you can be against another assistant's terms, and the
 * prototype signs in nowhere (it plays a sample answer). Both are said on the screen.
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { browserName } from "@/core/browser/names";
import { haptic, radius, useTheme } from "@/design";
import { SketchStage } from "@/features/chat/browser/SketchStage";
import { usePlayback } from "@/features/chat/browser/usePlayback";
import type { AssistantItem } from "@/features/chat/store";
import { ProtoNote } from "@/features/settings/ProtoNote";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { useVault } from "@/features/vault/store";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/presence";
import { Button, Text } from "@/ui";
import { ASSISTANTS, type ImportFrom } from "./assistants";
import { SAMPLE_ANSWER } from "./noted/sample-import";

type Browser = NonNullable<AssistantItem["browser"]>;

const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

/** The browser's script: what Sylo does, in the live line's words, and how long each takes (ms). */
function scriptFor(domain: string): { action: string; url?: string; ms: number }[] {
  return [
    { action: t`Opened ${domain}`, url: `${domain}/login`, ms: 1300 },
    { action: t`Filled in your saved login`, ms: 1500 },
    { action: t`Clicked “Log in”`, url: domain, ms: 1600 },
    { action: t`Filled in Message`, ms: 2400 },
    { action: t`Clicked “Send”`, ms: 2000 },
    { action: t`Read Here’s what I remember about you`, ms: 1800 },
  ];
}

export function ImportFetch({
  from,
  onAnswer,
  onStart,
  autoplay = false,
}: {
  from: ImportFrom;
  onAnswer: (text: string) => void;
  onStart?: () => void;
  autoplay?: boolean;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const name = useAgentName();
  const a = ASSISTANTS[from];
  const login = useVault((s) => s.logins.find((l) => l.site.domain === a.domain));
  const [fetching, setFetching] = useState(false);
  const [log, setLog] = useState<Browser["log"]>([]);
  const [width, setWidth] = useState(0);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const turnId = `import-${a.domain}`;
  const script = scriptFor(a.domain);
  const domain = a.domain;
  const browserLabel = browserName(name);
  const account = login?.account ?? "";

  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const start = () => {
    haptic("commit");
    setFetching(true);
    onStart?.();
    setLog([{ action: script[0].action, url: script[0].url, at: Date.now() }]);
    let t = 0;
    script.forEach((s, i) => {
      t += s.ms;
      if (i === 0) return;
      timers.current.push(setTimeout(() => setLog((l) => [...(l ?? []), { action: s.action, url: s.url, at: Date.now() }]), t - script[0].ms));
    });
    timers.current.push(setTimeout(() => onAnswer(SAMPLE_ANSWER), t));
  };
  // dev `?autoplay=fetch`: it starts by itself (a recording of the whole fetch)
  useEffect(() => {
    if (!autoplay || !login) return;
    const t = setTimeout(start, 900);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const browser: Browser = {
    session: { id: turnId, site: { domain: a.domain }, title: t`Log in · ${from}`, url: `${a.domain}/login` },
    at: 0,
    action: log?.[log.length - 1]?.action,
    log,
  };
  const play = usePlayback(turnId, browser);

  if (fetching) {
    return (
      <View style={styles.wrap}>
        <View style={[styles.stage, { backgroundColor: colors.bg.sunken }]} onLayout={(e) => setWidth(Math.floor(e.nativeEvent.layout.width))}>
          {width ? <SketchStage play={play} width={width} cursor={18} label={t`${browserLabel} on ${domain}`} /> : null}
        </View>
        <View style={styles.live}>
          <ActivityIndicator size="small" color={colors.text.secondary} />
          <Text variant="subheadline" color="secondary" accessibilityLiveRegion="polite" numberOfLines={1} style={styles.flex}>
            {browser.action ?? t`Opening ${domain}`}
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      <View style={[styles.card, { backgroundColor: colors.bg.surface }]}>
        <View
          style={styles.login}
          accessible
          accessibilityLabel={login ? t`Signs in as ${account}, with your ${from} login from the Vault` : t`No ${from} login in your Vault`}
        >
          <View style={[styles.key, { backgroundColor: colors.bg.sunken }]}>
            <SymbolView name={sym("key.fill", "key")} size={15} tintColor={login ? colors.text.primary : colors.text.tertiary} />
          </View>
          <View style={styles.flex}>
            <Text variant="body">{t`${from} login`}</Text>
            <Text variant="footnote" color="secondary">
              {login ? login.account : t`None saved yet`}
            </Text>
          </View>
        </View>
        {login ? (
          <Button label={t`Get my memories`} onPress={start} />
        ) : (
          <Button variant="secondary" label={t`Add your ${from} login`} onPress={() => openSettingsPage("vault/add-login", { site: a.domain })} />
        )}
      </View>
      <Text variant="footnote" color="tertiary" align="center">
        {t`Signing in for you may be against ${from}’s terms.`}
      </Text>
      <ProtoNote lead={t`Prototype: ${name} doesn’t sign in yet.`} rest={t`It brings back a sample.`} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 12 },
  flex: { flex: 1 },
  card: { borderRadius: radius.card, borderCurve: "continuous", padding: 16, gap: 16 },
  login: { flexDirection: "row", alignItems: "center", gap: 12 },
  key: { width: 36, height: 36, borderRadius: 10, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
  stage: { borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden" },
  live: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 4 },
});
