/**
 * Add a model, or fix one (Settings › Model › a logo, or Fix on a row): the guided flow, two steps behind a thin progress bar. The key comes first, because the
 * models a person can choose are the ones their key can run.
 *
 *   ▬▬ ▭▭        Step 1 of 2 · Key         Paste your Claude key   [ Paste ]   → checking → what is wrong, or on to the models     [ Continue ]
 *   ▬▬ ▬▬        Step 2 of 2 · Model       Pick a model  (search when long; the recommended one is chosen)                         [ Connect ]
 *
 * - Continue on the key step checks the key: your Sylo asks the provider what the key can run, which says whether it is taken (the six friendly states say what
 *   to do when it is not). When it is, the models step lists exactly those.
 * - Connect on the model step sets the model with that key: your Sylo makes one real call and answers. On success the choice is the new connection, the sheet
 *   shows it for a moment and closes, and the Connected list has its row, chosen. A model that doesn't run on this key says so, over the list it can run.
 * - Fix opens at the key step too, and the model the connection had stays chosen when the new key can still run it.
 * - The key is this sheet's own state, from the paste to the check; it is cleared when the check holds and goes with the sheet. Nothing here keeps it.
 * - A phone gets a sheet; a wide window gets the app's dialog card (./shell/dialog).
 *
 * Dev: /settings/model-add?provider=anthropic&fill=<model-sample SAMPLE_KEYS>&go=1 (the sample build only; go=1 presses Continue on the key, go=2 Connect as well).
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type ModelChoice, type ModelProvider, modelProviders } from "@sylo/protocol/client/model";
import * as Clipboard from "expo-clipboard";
import { useLocalSearchParams } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { deviceStore } from "@/core/platform/storage";
import { haptic, radius, typeScale, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DeclineButton, Field, PressableScale, Text, useSheetClose } from "@/ui";
import { secretField } from "@/ui/secret-field";
import { ChatGptSignIn, ConfirmPlan, WayChoice } from "./ChatGptLink";
import { chatgptShown, confirmationSeen, openaiKeyOffered, rememberConfirmation } from "./model-chatgpt";
import {
  type Connection,
  canVerify,
  chooseModel,
  connectionsOf,
  countWords,
  type Fail,
  failureGoesOnEdit,
  filterModels,
  type Guided,
  keyCheckOf,
  keyStepBusy,
  keyTitle,
  listingOf,
  offersPaste,
  ownModelPrivacyLine,
  STEP_LABELS,
  type Step,
  savedWords,
  searched,
  sourceWords,
  standingModel,
  startFix,
  startGuided,
  stepBack,
  stepNumber,
  toModel,
  verifyOf,
  wantsSearch,
} from "./model-connections";
import { MODEL_PAGE } from "./model-routes";
import { sampleFill, seedSampleLink, useSampleModelRoute } from "./model-sample-dev";
import { canChange, keyChange, keyLooksRight, modelLine, modelTitle, providerName } from "./model-settings";
import { useModel } from "./model-store";
import { ProviderLogo } from "./ProviderLogo";
import { SettingsDialog } from "./shell/dialog";

type Glyph = SymbolViewProps["name"];
const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as Glyph;
const G = {
  check: sym("checkmark", "check"),
  checkFill: sym("checkmark.circle.fill", "check_circle"),
  bad: sym("exclamationmark.circle.fill", "error"),
  warn: sym("exclamationmark.triangle.fill", "warning"),
  search: sym("magnifyingglass", "search"),
  back: sym("chevron.left", "chevron_left"),
};
/** How long the success is shown before the sheet closes. */
const SHOWN_MS = 1100;

const isProvider = (value: string | undefined): value is ModelProvider => (modelProviders as readonly string[]).includes(value ?? "");

export function ModelAddSheet() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{
    provider?: string;
    fix?: string;
    step?: string;
    fill?: string;
    go?: string;
    m?: string;
    model?: string;
    way?: string;
    at?: string;
  }>();
  useSampleModelRoute(params.model);
  // the provider asked for; OpenAI becomes ChatGPT when the person picks the account way, and ChatGPT becomes OpenAI when they go to a key instead
  // (read from the route on every render: on the web the params can arrive a render late; only the person's own switch is held)
  const [picked, setProvider] = useState<ModelProvider | undefined>(undefined);
  const provider = picked ?? (isProvider(params.provider) ? params.provider : undefined);
  const [pickedWay, setPickedWay] = useState(params.way === "own");
  const { leaving, close } = useSheetClose(MODEL_PAGE);
  const flow = useModel((s) => s.flow);
  const driven = useModel((s) => s.driver !== null);
  const takes = useModel((s) => s.takes);
  const names = useModel((s) => s.names);
  const held = flow.held;
  const editable = canChange({ driven, takes, held });
  const fixing =
    params.fix === "1" && provider !== undefined
      ? connectionsOf(held, names).find((c): c is Connection & { id: ModelProvider } => c.id === provider)
      : undefined;

  const [g, setG] = useState<Guided | undefined>(() => (provider === undefined ? undefined : fixing ? startFix(fixing) : startGuided(provider)));
  // a provider that came with the route a render late starts its steps then
  useEffect(() => {
    if (g === undefined && provider !== undefined) setG(fixing ? startFix(fixing) : startGuided(provider));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider]);
  // the key lives here and nowhere else: from the paste to the check
  const [apiKey, setApiKey] = useState(() => sampleFill(params.fill) ?? "");

  const listing = provider === undefined ? { phase: "idle" as const } : listingOf(flow, provider);
  const models = listing.phase === "ready" ? listing.models : [];
  const model = standingModel(models, g?.model) ?? g?.model;
  const verify = provider === undefined ? ({ phase: "idle" } as const) : verifyOf(flow, provider);
  const keyCheck = provider === undefined ? ({ phase: "idle" } as const) : keyCheckOf(flow, provider);
  // a change a closed sheet left on its way: the store takes one operation at a time, so Continue waits for it
  const busy = provider !== undefined && keyStepBusy(flow, provider);

  // ChatGPT: signed in to, not keyed. OpenAI offers the choice first when this Sylo takes a sign-in; a connection signed out opens on signing in again
  const link = useModel((s) => s.link);
  const takesLink = useModel((s) => s.takesLink);
  const canChatGpt = chatgptShown(held, takesLink);
  const keysOffered = openaiKeyOffered(held);
  // OpenAI's logo with a choice to make; where OpenAI keys are not offered there is nothing to choose, and it opens on ChatGPT's sign-in
  const opening = provider === "openai" && canChatGpt && !pickedWay && fixing === undefined;
  const choosing = opening;
  const chatgpt = provider === "chatgpt";
  const reSignIn = chatgpt && params.fix === "1";
  const [seen, setSeen] = useState<boolean | undefined>(undefined);
  const [now, setNow] = useState(() => Date.now());

  // what the last operation said was a sheet ago's, and so is a list it gave (it is the models of another key): let both go as this opens, and as it closes
  useEffect(() => {
    useModel.getState().forgetChecked();
    useModel.getState().settle();
    return () => {
      // closed during "Checking with ...": the change is already on its way, so the page says how it went
      useModel.getState().leaveSheet();
      useModel.getState().settle();
      useModel.getState().forgetChecked();
    };
  }, []);

  // Continue on the key asked for the list that key can run; when it comes in (and the key is the one it was asked with) the models step opens
  const asked = useRef(false);
  const listed = listing.phase === "ready";
  useEffect(() => {
    if (!asked.current || !listed || g?.step !== "key") return;
    asked.current = false;
    setG((now) => (now === undefined ? now : toModel(now)));
  }, [listed, g?.step]);
  // the models step needs the list its key gave: without one (it was let go) the key step is the way on
  useEffect(() => {
    if (g?.step === "model" && !listed) setG((now) => (now === undefined ? now : (stepBack(now) ?? now)));
  }, [g?.step, listed]);
  const checkKey = () => {
    if (provider === undefined || busy || !keyLooksRight(apiKey) || !canVerify({ typedOk: true, verify: keyCheck, editable })) return;
    haptic("select");
    // the list of this very key is already in (back from the models, key unchanged): on
    if (listed) {
      setG((now) => (now === undefined ? now : toModel(now)));
      return;
    }
    // only a check that started is waited for: one that could not start (another change is on its way) must not undo the one that did
    if (useModel.getState().check(provider, apiKey.trim())) asked.current = true;
  };

  // a check that held: shown, then the sheet goes (its route back to the page, which lists the new connection chosen)
  const done = verify.phase === "saved";
  useEffect(() => {
    if (!done) return;
    haptic("commit");
    setApiKey("");
    const timer = setTimeout(() => close(), SHOWN_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done]);

  // the ChatGPT sign-in: its clock while a code is shown, the one-time confirmation, and a sign-in left behind when the sheet goes
  const expiresAt = link.phase === "code" ? link.expiresAt : undefined;
  useEffect(() => {
    if (expiresAt === undefined) return;
    setNow(Date.now());
    // the minutes left, and the moment it runs out: that says so without waiting for your Sylo to
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    const out = setTimeout(() => setNow(Date.now()), Math.max(0, expiresAt - Date.now()) + 50);
    return () => {
      clearInterval(tick);
      clearTimeout(out);
    };
  }, [expiresAt]);
  const signedIn = chatgpt && link.phase === "done";
  useEffect(() => {
    if (!signedIn) return;
    haptic("commit");
    let live = true;
    void confirmationSeen(deviceStore()).then((was) => live && setSeen(was));
    return () => {
      live = false;
    };
  }, [signedIn]);
  // already told once: the sheet shows the connection for a moment and goes
  useEffect(() => {
    if (!signedIn || seen !== true) return;
    const timer = setTimeout(() => close(), SHOWN_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn, seen]);
  useEffect(() => () => useModel.getState().settleLink(), []);
  // Sign in again opens already signing in: the press that opened it was the consent
  const started = useRef(false);
  useEffect(() => {
    if (!chatgpt || started.current || !editable || link.phase !== "idle") return;
    if (!(reSignIn || (__DEV__ && params.go === "1"))) return;
    started.current = true;
    useModel.getState().startLink();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatgpt, editable]);
  // dev: lay the sign-in out at a step (code, expired, not_eligible, done) so a headless look gets each
  useEffect(() => {
    if (__DEV__ && chatgpt && params.at !== undefined) seedSampleLink(params.at);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatgpt]);

  const goKey = () => {
    useModel.getState().settleLink();
    setPickedWay(true);
    setProvider("openai");
    setG(startGuided("openai"));
  };
  const signIn = () => {
    haptic("select");
    useModel.getState().startLink();
  };
  const newCode = () => {
    haptic("select");
    useModel.getState().cancelLink();
    useModel.getState().startLink();
  };
  const stopSignIn = () => {
    // from a code or a failure: back to the plan view; from the plan view: out of the sheet (to the way to connect, when OpenAI offered one)
    if (link.phase !== "idle") {
      useModel.getState().cancelLink();
      return;
    }
    if (!reSignIn && canChatGpt && keysOffered && params.provider === "openai") {
      setProvider("openai");
      setG(startGuided("openai"));
      return;
    }
    close();
  };
  const gotIt = () => {
    haptic("commit");
    void rememberConfirmation(deviceStore());
    setSeen(true);
    close();
  };

  // nothing to ask about (a link with no provider): back to the page
  useEffect(() => {
    if (provider === undefined) close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider]);

  // a new key (typed, pasted or cleared) is a new try: what the last check said about the old one goes, and so does the list it gave
  const changeKey = (key: string) => {
    if (key === apiKey) return;
    setApiKey(key);
    asked.current = false;
    if (listed) useModel.getState().forgetChecked();
    if (failureGoesOnEdit(verify) || failureGoesOnEdit(keyCheck)) useModel.getState().settle();
  };

  // Connect turned the key down: the way on is the key step, with the list this key gave let go (a key that was not recognised is cleared, to paste another)
  const changeKeyAfterConnect = (why: "key_refused" | "no_money") => {
    asked.current = false;
    useModel.getState().settle();
    useModel.getState().forgetChecked();
    if (why === "key_refused") setApiKey("");
    setG((now) => (now === undefined ? now : (stepBack(now) ?? now)));
  };

  const send = () => {
    if (g === undefined || provider === undefined || model === undefined) return;
    if (!canVerify({ typedOk: keyLooksRight(apiKey), verify, editable })) return;
    haptic("select");
    useModel.getState().change(keyChange(flow, { provider, model, apiKey: apiKey.trim() }), provider);
  };
  // dev: press Continue on its own, so a headless look gets the checking and the failed states (go=1: the key; go=2: Connect on the models as well)
  // (through a ref: the sample's driver is laid out as this opens, so the press must be the latest render's)
  const press = useRef({ checkKey, send });
  press.current = { checkKey, send };
  useEffect(() => {
    if (!__DEV__ || params.go === undefined || g?.step !== "key" || apiKey === "") return;
    const timer = setTimeout(() => press.current.checkKey(), 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [g?.step]);
  useEffect(() => {
    if (!__DEV__ || params.go !== "2" || g?.step !== "model" || model === undefined) return;
    const timer = setTimeout(() => press.current.send(), 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [g?.step, model !== undefined]);

  if (g === undefined || provider === undefined) return null;
  const who = providerName(provider);
  const step: Step = g.step;
  const label = done
    ? t`${who} connected`
    : choosing
      ? t`Connect OpenAI`
      : chatgpt
        ? reSignIn
          ? t`Sign in to ChatGPT again`
          : t`Use your ChatGPT plan`
        : g.mode === "fix"
          ? t`Fix ${who}`
          : t`Connect ${who}`;

  return (
    <SettingsDialog label={label} leaving={leaving} onDismiss={() => close()} glide {...(chatgpt ? { maxWidth: 520 } : {})}>
      {done ? (
        <Done provider={provider} model={model ?? ""} name={model === undefined ? undefined : (names[model] ?? models.find((m) => m.id === model)?.name)} />
      ) : signedIn ? (
        seen === undefined ? null : seen === false ? (
          <ConfirmPlan onGotIt={gotIt} />
        ) : (
          <Connected />
        )
      ) : choosing ? (
        <View style={styles.sheet}>
          <View style={styles.top}>
            <ProviderLogo id="openai" size={36} />
            <Text variant="title.2" accessibilityRole="header" style={styles.title} numberOfLines={1}>
              {label}
            </Text>
          </View>
          <WayChoice onKey={goKey} onCancel={() => close()} editable={editable} keyOffered={keysOffered} />
        </View>
      ) : chatgpt ? (
        <ChatGptSignIn
          keyOffered={keysOffered}
          link={link}
          mode={reSignIn ? "again" : "add"}
          editable={editable}
          now={now}
          onContinue={signIn}
          onNewCode={newCode}
          onKey={goKey}
          onBack={stopSignIn}
        />
      ) : (
        <View style={styles.sheet}>
          <View style={styles.top}>
            <ProviderLogo id={provider} size={36} />
            <Text variant="title.2" accessibilityRole="header" style={styles.title} numberOfLines={1}>
              {label}
            </Text>
          </View>
          <StepBar step={stepNumber(step)} />
          {step === "key" ? (
            <KeyStep
              provider={provider}
              guided={g}
              apiKey={apiKey}
              onKey={changeKey}
              check={keyCheck}
              busy={busy}
              editable={editable}
              onContinue={checkKey}
              onBack={() => close()}
            />
          ) : (
            <ModelStep
              provider={provider}
              guided={g}
              models={models}
              model={model}
              listing={listing}
              verify={verify}
              onSearch={(q) => setG(searched(g, q))}
              onChoose={(id) => {
                // another model is a new try: what the last Connect said about the old one goes
                if (verify.phase === "failed") useModel.getState().settle();
                setG(chooseModel(g, id));
              }}
              onContinue={send}
              onChangeKey={changeKeyAfterConnect}
              onBack={() => setG((now) => (now === undefined ? now : (stepBack(now) ?? now)))}
              editable={editable}
            />
          )}
        </View>
      )}
    </SettingsDialog>
  );
}

// ---- step 2: the model ----

function ModelStep({
  provider,
  guided,
  models,
  model,
  listing,
  verify,
  onSearch,
  onChoose,
  onContinue,
  onChangeKey,
  onBack,
  editable,
}: {
  provider: ModelProvider;
  guided: Guided;
  models: readonly ModelChoice[];
  model: string | undefined;
  listing: ReturnType<typeof listingOf>;
  verify: ReturnType<typeof verifyOf>;
  onSearch: (q: string) => void;
  onChoose: (id: string) => void;
  onContinue: () => void;
  onChangeKey: (why: "key_refused" | "no_money") => void;
  onBack: () => void;
  editable: boolean;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const who = providerName(provider);
  const shown = filterModels(models, guided.query);
  const checking = verify.phase === "checking";
  return (
    <View style={styles.body}>
      <Text variant="headline" accessibilityRole="header">
        <Trans>Pick a model</Trans>
      </Text>
      {wantsSearch(models) ? <SearchBox value={guided.query} onChange={onSearch} placeholder={t`Search ${who}’s models`} /> : null}
      <View style={[styles.card, { backgroundColor: colors.bg.sunken }]} role="radiogroup" aria-label={t`${who} models`}>
        <ScrollView style={models.length > 7 ? styles.listScroll : undefined} nestedScrollEnabled keyboardShouldPersistTaps="handled">
          {shown.map((m, i) => (
            <ModelRow
              key={m.id}
              id={m.id}
              title={modelTitle(m)}
              tag={modelLine(m)}
              selected={m.id === model}
              last={i === shown.length - 1}
              onPress={() => !checking && onChoose(m.id)}
            />
          ))}
          {shown.length === 0 ? (
            <View style={styles.none}>
              <Text variant="footnote" color="secondary">
                <Trans>No model matches “{guided.query}”.</Trans>
              </Text>
            </View>
          ) : null}
        </ScrollView>
      </View>
      <Text variant="footnote" color="tertiary" style={styles.count}>
        {countWords(shown.length, models.length, guided.query)}
      </Text>
      <Text variant="footnote" color="tertiary" style={styles.hint} testID="model-source">
        {sourceWords(listing.phase === "ready" ? listing.source : "live", provider)}
      </Text>
      {checking ? <Checking provider={provider} /> : null}
      {verify.phase === "failed" ? (
        <Notice
          tone={verify.tone}
          title={verify.title}
          body={verify.body}
          testID="model-failed"
          {...(verify.atKey === undefined
            ? {}
            : { action: { label: t`Change key`, onPress: () => onChangeKey(verify.atKey as "key_refused" | "no_money"), testID: "model-change-key" } })}
        />
      ) : null}
      <Button
        label={t`Connect`}
        onPress={onContinue}
        loading={checking}
        disabled={model === undefined || !editable || verify.phase === "saved"}
        testID="model-continue"
      />
      <DeclineButton label={t`Back`} onPress={onBack} disabled={checking} />
    </View>
  );
}

function ModelRow({
  id,
  title,
  tag,
  selected,
  last,
  onPress,
}: {
  id: string;
  title: string;
  tag: string | undefined;
  selected: boolean;
  last: boolean;
  onPress: () => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressLarge"
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      aria-checked={selected}
      accessibilityLabel={tag ? t`${title}, ${tag}` : title}
      style={[styles.modelRow, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.separator }]}
      testID={`model-pick-${id}`}
    >
      <Text variant="body" numberOfLines={2} style={styles.flex}>
        {title}
      </Text>
      {tag ? (
        <Text variant="footnote" color={tag === t`Costly` ? "warning" : "accent"}>
          {tag}
        </Text>
      ) : null}
      <View
        style={[
          styles.radio,
          { borderColor: selected ? colors.accent.solid : colors.border.default, backgroundColor: selected ? colors.accent.solid : "transparent" },
        ]}
      >
        {selected ? <SymbolView name={G.check} size={11} weight="bold" tintColor={colors.text.inverse} /> : null}
      </View>
    </PressableScale>
  );
}

function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (q: string) => void; placeholder: string }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.search, { backgroundColor: colors.bg.sunken }]}>
      <SymbolView name={G.search} size={16} tintColor={colors.text.tertiary} />
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={colors.text.tertiary}
        accessibilityLabel={placeholder}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        clearButtonMode="while-editing"
        style={[styles.searchInput, { color: colors.text.primary }, Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null]}
      />
    </View>
  );
}

// ---- step 1: the key ----

function KeyStep({
  provider,
  guided,
  apiKey,
  onKey,
  check,
  busy,
  editable,
  onContinue,
  onBack,
}: {
  provider: ModelProvider;
  guided: Guided;
  apiKey: string;
  onKey: (key: string) => void;
  check: ReturnType<typeof keyCheckOf>;
  busy: boolean;
  editable: boolean;
  onContinue: () => void;
  onBack: () => void;
}) {
  useLanguageUpdates();
  const who = providerName(provider);
  const checking = check.phase === "checking";
  const [nothingToPaste, setNothingToPaste] = useState(false);
  const paste = async () => {
    const text = await Clipboard.getStringAsync().catch(() => "");
    if (text.trim() === "") {
      setNothingToPaste(true);
      return;
    }
    setNothingToPaste(false);
    haptic("select");
    onKey(text.trim());
  };
  return (
    <View style={styles.body}>
      <Text variant="headline" accessibilityRole="header">
        {keyTitle(provider, guided.mode)}
      </Text>
      <Field
        label={t`${who} key`}
        value={apiKey}
        onChangeText={onKey}
        placeholder={t`Paste your key`}
        returnKeyType="go"
        onSubmitEditing={onContinue}
        {...secretField(Platform.OS)}
        editable={editable && !checking}
        trailing={
          offersPaste(apiKey, check) ? (
            <PressableScale
              onPress={() => void paste()}
              accessibilityRole="button"
              accessibilityLabel={t`Paste`}
              disabled={!editable || checking}
              testID="model-paste"
            >
              <Text variant="subheadline" color="accent" style={styles.pasteText}>
                Paste
              </Text>
            </PressableScale>
          ) : undefined
        }
      />
      {nothingToPaste && offersPaste(apiKey, check) ? (
        <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite" testID="model-nothing-to-paste">
          <Trans>Nothing to paste. Copy your key first.</Trans>
        </Text>
      ) : null}
      {checking ? <Checking provider={provider} /> : null}
      {check.phase === "failed" ? <Notice tone={check.tone} title={check.title} body={check.body} testID="model-failed" /> : null}
      <Text variant="footnote" color="secondary" style={styles.privacy} testID="model-key-privacy">
        {ownModelPrivacyLine(provider)}
      </Text>
      <Button
        label={t`Continue`}
        onPress={onContinue}
        loading={checking || busy}
        disabled={busy || (!canVerify({ typedOk: keyLooksRight(apiKey), verify: check, editable }) && !checking)}
        testID="model-key-continue"
      />
      <DeclineButton label={t`Cancel`} onPress={onBack} disabled={checking} />
    </View>
  );
}

/** "Checking with ...": the call on its way, for the key and for Connect alike. */
function Checking({ provider }: { provider: ModelProvider }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const who = providerName(provider);
  return (
    <View style={[styles.checking, { backgroundColor: colors.bg.sunken }]} accessibilityLiveRegion="polite" testID="model-checking">
      <ActivityIndicator size="small" color={colors.text.secondary} />
      <View style={styles.flex}>
        <Text variant="body">{t`Checking with ${who}…`}</Text>
        <Text variant="footnote" color="secondary">
          <Trans>This takes a few seconds.</Trans>
        </Text>
      </View>
    </View>
  );
}

// ---- the parts ----

/** The progress bar: two thin segments, the done ones and the current filled, and the step's name under them. */
export function StepBar({ step }: { step: 1 | 2 }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const steps = STEP_LABELS();
  const total = steps.length;
  const stepName = steps[step - 1];
  return (
    <View
      style={styles.stepBar}
      accessibilityRole="progressbar"
      accessibilityLabel={t`Step ${step} of ${total}, ${stepName}`}
      accessibilityValue={{ min: 1, max: total, now: step }}
    >
      <View style={styles.segments}>
        {steps.map((label, i) => (
          <View key={label} style={[styles.segment, { backgroundColor: i < step ? colors.accent.solid : colors.bg.muted }]} />
        ))}
      </View>
      <Text variant="footnote" color="secondary">
        {t`Step ${step} of ${total} · ${stepName}`}
      </Text>
    </View>
  );
}

/** What went wrong, in a tinted box: the cause first, what to do second. Announced as it appears. */
function Notice({
  tone,
  title,
  body,
  testID,
  action,
}: {
  tone: Fail["tone"];
  title: string;
  body: string;
  testID?: string;
  action?: { label: string; onPress: () => void; testID: string };
}) {
  const { colors } = useTheme();
  const bad = tone === "bad";
  const ink = bad ? colors.status.dangerText : colors.status.warningText;
  return (
    <View
      style={[styles.notice, { backgroundColor: bad ? colors.status.dangerSubtle : colors.status.warningSubtle }]}
      accessibilityLiveRegion="polite"
      accessibilityRole="alert"
      testID={testID}
    >
      <SymbolView name={bad ? G.bad : G.warn} size={18} tintColor={ink} />
      <View style={styles.flex}>
        <Text variant="body" style={{ color: ink, fontWeight: "500" }}>
          {title}
        </Text>
        <Text variant="footnote" color="secondary">
          {body}
        </Text>
        {action ? (
          <Button
            label={action.label}
            variant="secondary"
            size="card"
            block={false}
            onPress={action.onPress}
            testID={action.testID}
            style={styles.noticeAction}
          />
        ) : null}
      </View>
    </View>
  );
}

/** The check held: a green check, who answers now, for a moment. */
function Done({ provider, model, name }: { provider: ModelProvider; model: string; name: string | undefined }): ReactNode {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View style={styles.done} accessibilityLiveRegion="polite" testID="model-done">
      <View style={[styles.doneDisc, { backgroundColor: colors.status.successSubtle }]}>
        <SymbolView name={G.checkFill} size={34} tintColor={colors.status.successText} />
      </View>
      <Text variant="title.2" align="center" accessibilityRole="header">
        <Trans>Connected</Trans>
      </Text>
      <ProviderLogo id={provider} size={40} />
      <Text variant="body" color="secondary" align="center">
        {savedWords(provider, model, name)}
      </Text>
    </View>
  );
}

/** The ChatGPT sign-in held and the person was told once already: who answers now, for a moment. */
function Connected(): ReactNode {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View style={styles.done} accessibilityLiveRegion="polite" testID="model-done">
      <View style={[styles.doneDisc, { backgroundColor: colors.status.successSubtle }]}>
        <SymbolView name={G.checkFill} size={34} tintColor={colors.status.successText} />
      </View>
      <Text variant="title.2" align="center" accessibilityRole="header">
        <Trans>Connected</Trans>
      </Text>
      <ProviderLogo id="chatgpt" size={40} />
      <Text variant="body" color="secondary" align="center">
        <Trans>Sylo now answers with your ChatGPT plan.</Trans>
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { gap: 16 },
  top: { flexDirection: "row", alignItems: "center", gap: 12 },
  title: { flex: 1 },
  body: { gap: 14 },
  gap: { gap: 12 },
  flex: { flex: 1, minWidth: 0 },
  stepBar: { gap: 8 },
  segments: { flexDirection: "row", gap: 6 },
  segment: { flex: 1, height: 4, borderRadius: 2 },
  loading: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 24, justifyContent: "center" },
  card: { borderRadius: radius.row, borderCurve: "continuous", overflow: "hidden" },
  listScroll: { maxHeight: 320 },
  modelRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingHorizontal: 16, paddingVertical: 8 },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  none: { padding: 20, alignItems: "center" },
  count: { marginHorizontal: 4, marginTop: -6 },
  hint: { marginHorizontal: 4, marginTop: -10 },
  search: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, height: 44, borderRadius: radius.row, borderCurve: "continuous" },
  searchInput: { flex: 1, fontSize: typeScale.input.fontSize, height: 44 },
  privacy: { marginHorizontal: 4 },
  pasteText: { fontWeight: "500" },
  checking: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderRadius: radius.row, borderCurve: "continuous" },
  noticeAction: { alignSelf: "flex-start", marginTop: 8 },
  notice: { flexDirection: "row", alignItems: "flex-start", gap: 10, padding: 14, borderRadius: radius.row, borderCurve: "continuous" },
  done: { alignItems: "center", gap: 14, paddingVertical: 24 },
  doneDisc: { width: 72, height: 72, borderRadius: 36, alignItems: "center", justifyContent: "center" },
});
