/**
 * Use a model on this computer (Settings › Model › On this computer › Local model): the guided flow, three steps behind a thin progress bar. The desktop app finds the
 * model apps on this computer, lists the models Sylo could use, and makes one real call with a tool before the model is chosen.
 *
 *   ▬▬ ▭▭ ▭▭   Step 1 of 3 · Find    Ollama · LM Studio, as found    (nothing found: two download links, and it keeps looking)     [ Continue ]
 *   ▬▬ ▬▬ ▭▭   Step 2 of 3 · Model   Only the models that can use tools and fit this computer, with the count left out                [ Continue ]
 *   ▬▬ ▬▬ ▬▬   Step 3 of 3 · Test    "Used a tool and read its answer", first words and speed in plain words                     [ Use this model ]
 *
 * - "Use another app" (Find's last row) is a step of its own, still step 1: the address of any app that speaks the OpenAI format and the key it asks for, if any, a
 *   Check connection that says plainly what answered, and then Model, Test and Use as for any app. The address and key are held here only while the sheet is open
 *   and go to this computer's commands and nowhere else; the key is a hidden field, read back only as how it ends, and nothing here logs either.
 * - Everything is this computer's own: the page never reaches an app's address (core/desktop/local-model.ts). A phone or a browser has no such window, so this sheet
 *   closes on them.
 * - Use this model has this computer write its choice (`local_model_use`) and then sends `model_set` provider `local` with the app and the room (./model-settings localChange);
 *   no key. The sheet shows it for a moment and closes, and the Connected list has its row, chosen.
 * - Fix on a local row opens this sheet at Find again.
 *
 * Dev (the sample build): /settings/model-local?model=local&local=<model-sample SAMPLE_LOCAL_HOSTS>&at=find|app|model|test, and for `app` &address=<typed>&key=<typed>&go=1
 * (go=1 presses Check connection).
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { LOCAL_APP_NAMES, LOCAL_CONTEXT, type LocalKind } from "@sylo/protocol/client/model";
import { useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { MOCK } from "@/api/config";
// without an extension, Metro takes local-model.ts on phones and local-model.web.ts on the web
import { windowLocalModel } from "@/core/desktop/local-model";
import type { Probe, TestAnswer } from "@/core/desktop/local-model-commands";
import { haptic, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { DESKTOP } from "@/nav/desktop";
import { Button, DeclineButton, Field, Text, useSheetClose } from "@/ui";
import { openLink } from "./links";
import { AppDot, CheckLine, G, LocalNotice, LocalStepBar, PickRow, s, Well } from "./local-parts";
import {
  ADDRESS_HELP,
  ANOTHER_APP,
  APP_DOWNLOADS,
  appLine,
  type CheckedApp,
  canCheck,
  checkedLine,
  checkedOf,
  chooseApp,
  chooseLocalModel,
  findFooter,
  findState,
  foundApps,
  GET_MODEL_URL,
  KEY_HELP,
  LOCAL_TITLE,
  leftOutWords,
  localBack,
  localModelLabel,
  localNext,
  localStepNumber,
  missingApps,
  modelItems,
  needsModel,
  OTHER_APP_MODELS_NOTE,
  PRIVACY_HERE,
  privacyAt,
  readyApp,
  refusedUseWords,
  standingRoute,
  startAnotherApp,
  startLocal,
  testView,
} from "./model-local";
import { MODEL_PAGE } from "./model-routes";
import { sampleLocalInvoke, useSampleModelRoute } from "./model-sample-dev";
import { canChange, localChange } from "./model-settings";
import { useModel } from "./model-store";
import { LocalLogo } from "./ProviderLogo";
import { SettingsDialog } from "./shell/dialog";

/** How often Find looks again while the sheet is on it. */
const LOOK_MS = 3000;
/** How long the success is shown before the sheet closes. */
const SHOWN_MS = 1100;

const AT = { find: "find", app: "app", model: "model", test: "test" } as const;

export function ModelLocalSheet() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ model?: string; local?: string; at?: string; address?: string; key?: string; go?: string }>();
  useSampleModelRoute(params.model);
  const { leaving, close } = useSheetClose(MODEL_PAGE);
  const flow = useModel((st) => st.flow);
  const driven = useModel((st) => st.driver !== null);
  const takes = useModel((st) => st.takes);
  const names = useModel((st) => st.names);
  const editable = canChange({ driven, takes, held: flow.held });
  const bridge = useMemo(() => windowLocalModel(DESKTOP, MOCK ? sampleLocalInvoke(params.local) : undefined), [params.local]);

  const [g, setG] = useState(() =>
    params.at === "app" ? startAnotherApp() : startLocal(params.at === "model" || params.at === "test" ? AT[params.at] : "find"),
  );
  const [probe, setProbe] = useState<Probe | undefined>(undefined);
  // "Use another app": what was typed, and what this computer said of it; both go with the sheet
  const [typed, setTyped] = useState<{ address: string; key: string }>(() =>
    MOCK ? { address: params.address ?? "", key: params.key ?? "" } : { address: "", key: "" },
  );
  const [checked, setChecked] = useState<CheckedApp>({ state: "idle" });
  const checks = useRef(0);
  const [answer, setAnswer] = useState<TestAnswer | undefined>(undefined);
  const [using, setUsing] = useState<"idle" | "writing" | { readonly words: string }>("idle");
  const runs = useRef(0);

  // the apps on this computer, looked at now and every few seconds while Find shows: a person who installs one or switches it on sees it appear
  useEffect(() => {
    if (g.step !== "find") {
      return;
    }
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      const seen = await bridge.probe();
      if (gone) {
        return;
      }
      setProbe(seen);
      timer = setTimeout(() => void look(), LOOK_MS);
    };
    void look();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [bridge, g.step]);

  // the app and the model chosen stand on what was found: the first ready app, the one already loaded; the other app's are its own, as the check listed them
  const { seen, app, model, typedApp } = standingRoute(g, probe, checked, typed);
  const found = app === undefined ? undefined : readyApp(seen, app);
  // a step opened straight (a dev link) needs the probe once
  useEffect(() => {
    if (g.step === "find" || probe !== undefined) {
      return;
    }
    void bridge.probe().then(setProbe);
  }, [bridge, g.step, probe]);

  const check = useCallback(async () => {
    if (!canCheck(typed.address) || checked.state === "checking") {
      return;
    }
    haptic("select");
    const mine = ++checks.current;
    setChecked({ state: "checking" });
    const said = await bridge.probeAddress({ address: typed.address.trim(), key: typed.key.trim() });
    if (checks.current === mine) {
      setChecked(checkedOf(said));
    }
  }, [bridge, typed, checked.state]);
  // a dev link can press it once (the sample build only)
  useEffect(() => {
    if (MOCK && params.go === "1" && g.step !== "find") {
      void check();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const edit = (next: { address: string; key: string }) => {
    checks.current += 1;
    setChecked({ state: "idle" });
    setTyped(next);
  };

  // what the sheet opened by `at` stood on: the app and model above, once found
  const pick = { ...g, ...(app === undefined ? {} : { app }), ...(model === undefined ? {} : { model }) };

  // the test call, made as the third step opens (and again on "Test again" or a better pick)
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (g.step !== "test" || app === undefined || model === undefined) {
      return;
    }
    const mine = ++runs.current;
    setAnswer(undefined);
    setUsing("idle");
    void bridge.test({ app, model, context: LOCAL_CONTEXT, at: typedApp }).then((said) => {
      if (runs.current === mine) {
        setAnswer(said);
      }
    });
    return () => {
      runs.current += 1;
    };
    // `typedApp` stands on the typed address and key, which cannot change while the test step is open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, g.step, app, model, round]);

  // what the last operation said was a sheet ago's: let it go as this opens and as it closes (the Model page shows a change still on its way)
  useEffect(() => {
    useModel.getState().forgetChecked();
    useModel.getState().settle();
    return () => {
      useModel.getState().leaveSheet();
      useModel.getState().settle();
    };
  }, []);

  // the change held: shown, then the sheet goes (its route back to the page, which lists the connection chosen)
  const done = flow.saved === true && flow.pending === undefined;
  useEffect(() => {
    if (!done) {
      return;
    }
    haptic("commit");
    const timer = setTimeout(() => close(), SHOWN_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done]);

  const next = useCallback(() => {
    haptic("select");
    setG((now) => localNext({ ...now, ...(app === undefined ? {} : { app }), ...(model === undefined ? {} : { model }) }, seen));
  }, [app, model, seen]);
  const back = () => {
    const before = localBack(pick);
    if (before === undefined) {
      close();
    } else {
      setG(before);
    }
  };

  const use = async (chosen: string) => {
    if (app === undefined || using === "writing" || !editable) {
      return;
    }
    haptic("select");
    setUsing("writing");
    const saved = await bridge.use({ app, model: chosen, context: LOCAL_CONTEXT, at: typedApp });
    if (!saved.ok) {
      // this computer keeps a test for a few minutes: one that has gone stale is run again, and what it says is on the step as it runs
      if (saved.code === "not_tested") {
        setRound((n) => n + 1);
        return;
      }
      setUsing({ words: refusedUseWords(saved.code, app) });
      return;
    }
    const known = found?.models.find((m) => m.id === chosen)?.name;
    if (known !== undefined) {
      useModel.getState().heardNames({ [chosen]: known });
    }
    // only a change that started is waited for
    if (!useModel.getState().change(localChange(flow, { app, model: chosen, context: LOCAL_CONTEXT }), "local")) {
      setUsing({ words: t`Another change is on its way. Try again in a moment.` });
    } else {
      setUsing("idle");
    }
  };

  // a phone or a browser tab has no computer of its own to ask: back to the page
  useEffect(() => {
    if (!bridge.available) {
      close();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge.available]);
  if (!bridge.available) {
    return null;
  }

  const label = done ? t`Local model connected` : LOCAL_TITLE();
  return (
    <SettingsDialog label={label} leaving={leaving} onDismiss={() => close()} glide maxWidth={520}>
      {done ? (
        <Done model={model ?? ""} app={app} typed={g.typed === true} name={model === undefined ? undefined : names[model]} />
      ) : (
        <View style={st.sheet}>
          <View style={st.top}>
            <LocalLogo size={36} />
            <Text variant="title.2" accessibilityRole="header" style={s.flex} numberOfLines={2}>
              {LOCAL_TITLE()}
            </Text>
          </View>
          <LocalStepBar step={localStepNumber(g.step)} />
          {g.step === "find" ? (
            <FindStep
              probe={probe}
              app={app}
              onApp={(a) => setG((now) => chooseApp(now, a))}
              onOther={() => setG(startAnotherApp())}
              onContinue={next}
              onCancel={() => close()}
            />
          ) : g.step === "app" ? (
            <AnotherAppStep typed={typed} onTyped={edit} checked={checked} onCheck={() => void check()} onContinue={next} onBack={back} />
          ) : g.step === "model" ? (
            <ModelStep
              probe={seen}
              app={app}
              typed={g.typed === true}
              model={model}
              onModel={(id) => setG((now) => chooseLocalModel({ ...now, ...(app === undefined ? {} : { app }) }, id))}
              onContinue={next}
              onBack={back}
            />
          ) : (
            <TestStep
              app={app}
              model={model}
              answer={answer}
              names={{ ...names, ...Object.fromEntries((found?.models ?? []).map((m) => [m.id, m.name])) }}
              address={typedApp?.address}
              using={using}
              flowProblem={flow.failed?.op === "set" && flow.failed.sheet === true ? flow.problem : undefined}
              working={flow.pending?.op === "set"}
              editable={editable}
              onUse={(id) => void use(id)}
              onPick={(id) => setG((now) => chooseLocalModel({ ...now, ...(app === undefined ? {} : { app }) }, id))}
              onAgain={() => setRound((n) => n + 1)}
              onModels={() => setG((now) => ({ ...now, step: "model" }))}
              onBack={back}
            />
          )}
        </View>
      )}
    </SettingsDialog>
  );
}

// ---- step 1: Find ----

function FindStep({
  probe,
  app,
  onApp,
  onOther,
  onContinue,
  onCancel,
}: {
  probe: Probe | undefined;
  app: LocalKind | undefined;
  onApp: (app: LocalKind) => void;
  onOther: () => void;
  onContinue: () => void;
  onCancel: () => void;
}) {
  useLanguageUpdates();
  const state = findState(probe);
  const apps = foundApps(probe);
  const missing = missingApps(probe);
  const empty = apps.find(needsModel);
  const emptyApp = empty === undefined ? "" : LOCAL_APP_NAMES[empty.app];
  const footer = findFooter(state);
  return (
    <View style={st.body}>
      <Text variant="headline" accessibilityRole="header">
        {state === "nothing" ? t`Nothing found on this computer yet` : state === "looking" ? t`Looking on this computer` : t`Found on this computer`}
      </Text>
      {state === "nothing" ? (
        <Text variant="body" color="secondary">
          <Trans>Install one of these free apps. Sylo keeps looking and shows it here when it finds one.</Trans>
        </Text>
      ) : null}
      {apps.length > 0 ? (
        <Well testID="local-apps">
          {apps.map((a, i) => (
            <PickRow
              key={a.app}
              title={LOCAL_APP_NAMES[a.app]}
              line={appLine(a)}
              leading={<AppDot letter={a.app === "ollama" ? "O" : "L"} />}
              selected={a.app === app}
              off={a.state !== "ready" || a.models.length === 0}
              last={i === apps.length - 1}
              onPress={() => onApp(a.app)}
              testID={`local-app-${a.app}`}
            />
          ))}
        </Well>
      ) : null}
      {empty !== undefined ? (
        <Well>
          <PickRow
            external
            last
            title={t`Get a model`}
            line={t`${emptyApp} has none yet. Models are free to download.`}
            onPress={() => openLink(GET_MODEL_URL)}
            testID="local-get-model"
          />
        </Well>
      ) : null}
      {state === "nothing" || state === "attention" ? (
        <Well testID="local-downloads">
          {missing.map((a, i) => (
            <PickRow
              key={a}
              external
              title={APP_DOWNLOADS[a].name}
              line={APP_DOWNLOADS[a].label}
              leading={<AppDot letter={a === "ollama" ? "O" : "L"} />}
              last={i === missing.length - 1}
              onPress={() => openLink(APP_DOWNLOADS[a].url)}
              testID={`local-download-${a}`}
            />
          ))}
        </Well>
      ) : null}
      <Well testID="local-other">
        <PickRow next last title={ANOTHER_APP().title} line={ANOTHER_APP().line} onPress={onOther} testID="local-other-app" />
      </Well>
      {footer === undefined ? null : <CheckLine item={footer} />}
      <Text variant="footnote" color="tertiary" style={st.hint}>
        <Trans>Sylo looks only on this computer, at the places these apps use.</Trans>
      </Text>
      <Button label={t`Continue`} onPress={onContinue} disabled={app === undefined} testID="local-continue" />
      <DeclineButton label={t`Cancel`} onPress={onCancel} />
    </View>
  );
}

// ---- step 1, another app: an address and a key ----

function AnotherAppStep({
  typed,
  onTyped,
  checked,
  onCheck,
  onContinue,
  onBack,
}: {
  typed: { address: string; key: string };
  onTyped: (next: { address: string; key: string }) => void;
  checked: CheckedApp;
  onCheck: () => void;
  onContinue: () => void;
  onBack: () => void;
}) {
  useLanguageUpdates();
  const line = checkedLine(checked, typed.address, typed.key);
  const ready = checked.state === "ok" && checked.app.state === "ready" && checked.app.models.length > 0;
  const checking = checked.state === "checking";
  return (
    <View style={st.body}>
      <Text variant="headline" accessibilityRole="header">
        {ANOTHER_APP().title}
      </Text>
      <Text variant="body" color="secondary">
        <Trans>Any app that speaks the OpenAI format, like llama.cpp, vLLM, Jan or LocalAI. Sylo asks it from this computer only.</Trans>
      </Text>
      <Field
        label={t`Address`}
        value={typed.address}
        onChangeText={(address) => onTyped({ ...typed, address })}
        placeholder="192.168.1.20:8080"
        helper={ADDRESS_HELP()}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        autoComplete="off"
        keyboardType="url"
        returnKeyType="go"
        onSubmitEditing={onCheck}
        testID="local-address"
      />
      <Field
        label={t`Key (optional)`}
        value={typed.key}
        onChangeText={(key) => onTyped({ ...typed, key })}
        placeholder={t`Only if the app asks for one`}
        helper={KEY_HELP()}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        autoComplete="off"
        returnKeyType="go"
        onSubmitEditing={onCheck}
        testID="local-key"
      />
      {line === undefined ? null : (
        <Well testID="local-checked">
          <CheckLine item={line} />
        </Well>
      )}
      <Button
        label={ready ? t`Continue` : t`Check connection`}
        onPress={ready ? onContinue : onCheck}
        loading={checking}
        disabled={!ready && !canCheck(typed.address)}
        testID={ready ? "local-continue" : "local-check"}
      />
      <DeclineButton label={t`Back`} onPress={onBack} />
    </View>
  );
}

// ---- step 2: Model ----

function ModelStep({
  probe,
  app,
  model,
  onModel,
  onContinue,
  onBack,
  typed,
}: {
  probe: Probe | undefined;
  app: LocalKind | undefined;
  /** The app came from "Use another app" (the address goes with it), whatever kind it is. */
  typed: boolean;
  model: string | undefined;
  onModel: (id: string) => void;
  onContinue: () => void;
  onBack: () => void;
}) {
  useLanguageUpdates();
  const found = app === undefined ? undefined : readyApp(probe, app);
  const items = found === undefined ? [] : modelItems(found);
  const left = found === undefined ? undefined : leftOutWords(found);
  return (
    <View style={st.body}>
      <Text variant="headline" accessibilityRole="header">
        <Trans>Pick a model</Trans>
      </Text>
      <Well testID="local-models">
        {items.map((m, i) => (
          <PickRow
            key={m.id}
            title={m.title}
            line={m.line}
            {...(m.tag === undefined ? {} : { tag: m.tag })}
            selected={m.id === model}
            last={i === items.length - 1}
            onPress={() => onModel(m.id)}
            testID={`local-pick-${m.id}`}
          />
        ))}
      </Well>
      {left !== undefined ? (
        <Text variant="footnote" color="tertiary" style={st.hint} testID="local-left-out">
          {left}
        </Text>
      ) : null}
      {typed ? (
        <Text variant="footnote" color="tertiary" style={st.hint} testID="local-other-note">
          {OTHER_APP_MODELS_NOTE()}
        </Text>
      ) : null}
      <Button label={t`Continue`} onPress={onContinue} disabled={model === undefined} testID="local-continue" />
      <DeclineButton label={t`Back`} onPress={onBack} />
    </View>
  );
}

// ---- step 3: Test ----

function TestStep({
  app,
  model,
  answer,
  names,
  address,
  using,
  flowProblem,
  working,
  editable,
  onUse,
  onPick,
  onAgain,
  onModels,
  onBack,
}: {
  app: LocalKind | undefined;
  model: string | undefined;
  answer: TestAnswer | undefined;
  names: Readonly<Record<string, string>>;
  /** Where the app is, when the person typed it here. */
  address: string | undefined;
  using: "idle" | "writing" | { readonly words: string };
  flowProblem: string | undefined;
  working: boolean;
  editable: boolean;
  onUse: (id: string) => void;
  onPick: (id: string) => void;
  onAgain: () => void;
  onModels: () => void;
  onBack: () => void;
}) {
  useLanguageUpdates();
  if (app === undefined || model === undefined) {
    return null;
  }
  const view = testView({ app, model, answer, names });
  const notice = view.notice;
  const busy = using === "writing" || working;
  const slow = notice?.pick !== undefined;
  const label = localModelLabel(model, names[model]);
  const pickLabel = notice?.pick === undefined ? "" : localModelLabel(notice.pick, names[notice.pick]);
  return (
    <View style={st.body}>
      <Text variant="headline" accessibilityRole="header">
        <Trans>Test call</Trans>
      </Text>
      <Well testID="local-test">
        {view.lines.map((line) => (
          <CheckLine key={line.text} item={line} />
        ))}
      </Well>
      {notice ? (
        <LocalNotice
          notice={notice}
          testID="local-notice"
          {...(notice.pick !== undefined
            ? {
                action: {
                  label: t`Use ${pickLabel}`,
                  onPress: () => onPick(notice.pick as string),
                  testID: "local-better",
                },
              }
            : notice.after === "models"
              ? { action: { label: t`Pick another`, onPress: onModels, testID: "local-another" } }
              : notice.after === "again"
                ? { action: { label: t`Test again`, onPress: onAgain, testID: "local-again" } }
                : {})}
        />
      ) : null}
      {typeof using === "object" ? <LocalNotice notice={{ tone: "warn", title: t`That didn’t save`, body: using.words }} testID="local-use-failed" /> : null}
      {flowProblem !== undefined ? <LocalNotice notice={{ tone: "warn", title: t`That didn’t save`, body: flowProblem }} testID="local-set-failed" /> : null}
      <Text variant="footnote" color="secondary" style={st.hint}>
        {address === undefined ? PRIVACY_HERE() : privacyAt(address)}
      </Text>
      <Button
        label={slow ? t`Use it anyway` : t`Use this model`}
        {...(slow ? { variant: "secondary" as const } : {})}
        onPress={() => onUse(model)}
        loading={busy}
        disabled={!view.canUse || !editable || busy}
        accessibilityLabel={view.canUse ? (slow ? t`Use it anyway ${label}` : t`Use ${label}`) : t`Use this model`}
        testID="local-use"
      />
      <DeclineButton label={t`Back`} onPress={onBack} disabled={busy} />
    </View>
  );
}

/** The change held: a green check, who answers now, for a moment. */
function Done({ model, app, typed, name }: { model: string; app: LocalKind | undefined; typed: boolean; name: string | undefined }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const modelName = localModelLabel(model, name);
  const appLabel = app === undefined ? "" : LOCAL_APP_NAMES[app];
  return (
    <View style={st.done} accessibilityLiveRegion="polite" testID="local-done">
      <View style={[st.disc, { backgroundColor: colors.status.successSubtle }]}>
        <SymbolView name={G.checkFill} size={34} tintColor={colors.status.successText} />
      </View>
      <Text variant="title.2" align="center" accessibilityRole="header">
        <Trans>Connected</Trans>
      </Text>
      <LocalLogo size={40} />
      <Text variant="body" color="secondary" align="center">
        {app === undefined
          ? t`Sylo now answers with ${modelName}`
          : typed
            ? t`Sylo now answers with ${modelName} from the app you added, through this computer.`
            : t`Sylo now answers with ${modelName} from ${appLabel} on this computer.`}
      </Text>
    </View>
  );
}

const st = StyleSheet.create({
  sheet: { gap: 16 },
  top: { flexDirection: "row", alignItems: "center", gap: 12 },
  body: { gap: 14 },
  hint: { marginHorizontal: 4 },
  done: { alignItems: "center", gap: 14, paddingVertical: 24 },
  disc: { width: 72, height: 72, borderRadius: 36, alignItems: "center", justifyContent: "center" },
});
