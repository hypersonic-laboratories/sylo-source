/**
 * Add a login (Settings → Logins → Add a login): straight into the Vault, the way the chat's sign-in
 * card saves one ("Save a login").
 *
 *   Site                 [ netflix.com              ]
 *   Email or username    [ you@example.com          ]
 *   Signs in with        ( Password | Social | Email code )      tiles, each with its glyph; Social opens a grid of the accounts' marks
 *   Password (optional)  [ ••••••••••        Show   ]     a site with no password is a login too
 *   Authenticator code   Add                              its 2FA key, kept with this login
 *   When your Sylo signs in   ( Ask me first | On its own )   Add only; starts on the person's last choice, else Ask me first (./fills.ts)
 *   🔒 Everything here goes only into your Vault. Sylo never reads it.
 *   [ Save login ]
 *
 * - A login holds an account, a password or both. Social asks who the account is with (Google, Apple, a name typed), and an emailed code or a
 *   passkey needs nothing more; the choice is kept with the login so your Sylo knows how to sign in there.
 * - The authenticator row opens the key of the site's 2FA (scan its QR code, or paste the key or its otpauth:// link); it is kept as the code of
 *   this login. If it can't be kept, the login still is, and the person is told.
 * - Checked on Save, never by a disabled button: what's missing is said under its field and
 *   the first such field takes focus. Save looks unavailable until the site and an account or a password are filled.
 * - "Suggest a strong password" (Add only, not on an Edit) fills the field with one (generate.ts), shown so the person sees it; it is theirs to
 *   change, and it is never chosen for them.
 * - The password lives in this form's state until Save hands it to your Vault (sealed on this phone, a
 *   signed-in build's: core/vault; the sample story's pod.ts otherwise), then it's cleared; leaving the
 *   page drops it. iOS password autofill is welcome (it's your own manager).
 * - "When your Sylo signs in" (Add only, never in a store build): Ask me first, or On its own. It starts on the choice the person made on the login they saved last that says one, else "Ask me first" (`lastFills`; never from the account's level alone)
 *   first (Transcendence chosen with that wording), else "Ask me first", and says so. "On its own" is written only after the person's passkey confirms
 *   it, in a check of its own; a device that cannot confirm shows "Ask me first" read-only and writes "ask". The login's
 *   page (./ItemScreen) changes it later, behind the same check.
 * - A site no login is kept for (a bank, or one of your never-fill sites) is said under Site.
 * - Saved: `success`, the words are spoken, and you are back on the list with it at the top.
 *
 * Your Sylo can open it for the person (route params `request`, `edit`, and the prefill `site` and `account`; client protocol, rules 819 to 824,
 * ./requests.ts plans which). Then the title says Edit when `edit` names a login held here (the password is retyped; a blank username keeps
 * the one held), Save first asks the device's own check of the person ("Save your netflix.com login"), and only after it writes and answers
 * `done`. A check that fails or is dismissed writes nothing and leaves the request open. "Not now" answers `declined`. The password stays in
 * this form and goes nowhere but the Vault.
 *
 * Dev: ?state=filled|invalid · ?autoplay=1 (types a sample login and saves it).
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { router, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, type TextInput, View } from "react-native";
import { inDesktopApp } from "@/core/platform/web-passkey";
import { announce, haptic, useTheme } from "@/design";
import { BLOCK_AIR } from "@/features/settings/page-air";
import { Group, Row, SettingsPage } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useCoverWhileFocused } from "@/presence";
import { sentenceCase, useAgentName } from "@/state/onboarding";
import { Button, Field, lastWordsTogether, PressableScale, Text } from "@/ui";
import { authenticatorRow } from "./auth-row";
import { FillsSwitch } from "./FillsSwitch";
import { addFills, lastFills, readOnlyLine } from "./fills";
import { signInWords, siteFrom, siteIsLong, siteOwner, siteTrimmed } from "./format";
import { suggestPassword } from "./generate";
import { editedLogin, newLogin } from "./login-writes";
import { ClaimNote, goesCode as goesKey, goesLogin } from "./parts";
import { canConfirmWithPasskey } from "./passkey";
import { askedChoices } from "./requests";
import { CAN_SCAN_KEY, ScanKey } from "./ScanKey";
import { Methods, Providers } from "./SignInParts";
import { SiteIcon } from "./SiteIcon";
import { AUTH_ICON, OTHER_PROVIDER, offeredMethods, PROVIDERS, SAYS, type SignInChoice } from "./sign-in";
import { useVault } from "./store";
import type { LoginFills } from "./types";
import { checkNotice, unableToSave } from "./unable";
import { useVaultRequest } from "./useVaultRequest";

/** What the form says on a device with no passkey check: nothing was saved, and the next step for this kind of device. */
const OS = Platform.OS === "ios" || Platform.OS === "android" ? Platform.OS : inDesktopApp() ? "desktop" : "web";

type Errors = { site?: string; account?: string; password?: string; provider?: string; key?: string; form?: string };

/** What the form says is kept under every login whose sign-in isn't a typed password. */
const goesBoth = (): string => t`Your password and key go only into your Vault. Sylo never reads them.`;
const goesAny = (): string => t`Everything here goes only into your Vault. Sylo never reads it.`;

/** How long the Site field stands still before its icon is asked for. */
const ICON_AFTER_MS = 800;

const SAMPLE = { site: "netflix.com", account: "you@example.com", password: "sample-pass-2026" };

export function AddLoginScreen() {
  useLanguageUpdates();
  const { colors } = useTheme();
  // `site`: the site to sign in to, already filled (an import from another assistant asks for its login)
  const params = useLocalSearchParams<{
    state?: string;
    autoplay?: string;
    site?: string;
    account?: string;
    request?: string;
    edit?: string;
    method?: string;
    provider?: string;
    fills?: string;
  }>();
  const asked = useVaultRequest(params.request);
  const name = useAgentName();
  const editId = useVault((s) => (params.edit && s.logins.some((login) => login.id === params.edit) ? params.edit : undefined));
  const filled = __DEV__ && (params.state === "filled" || params.state === "invalid");
  // an edit starts from the site held, which the person may change
  const [site, setSite] = useState(() =>
    filled
      ? params.state === "invalid"
        ? "netflix"
        : SAMPLE.site
      : (params.site ?? useVault.getState().logins.find((login) => login.id === params.edit)?.site.domain ?? ""),
  );
  // an edit starts from the account held (when this build has it whole); a blank one keeps it
  const [account, setAccount] = useState(() =>
    filled && params.state === "filled" ? SAMPLE.account : (params.account ?? (params.edit ? (useVault.getState().accountOf(params.edit) ?? "") : "")),
  );
  const [password, setPassword] = useState(filled && params.state === "filled" ? SAMPLE.password : "");
  // how it signs in: an edit starts from the login held; a login saved before there was a choice is a password
  const held = useVault((s) => s.logins.find((login) => login.id === params.edit));
  // what the route says, as a request from your Sylo's does (how it signs in, and for an add who signs in), is picked to start with; the person changes or keeps it
  const [said] = useState(() => askedChoices(params, held?.method, editId === undefined));
  const [method, setMethod] = useState<SignInChoice>(said.method ?? held?.method ?? "password");
  const [provider, setProvider] = useState<string | null>(() => {
    if (said.provider !== undefined) return said.provider;
    if (!held?.provider) return null;
    return (PROVIDERS as readonly string[]).includes(held.provider) ? held.provider : OTHER_PROVIDER;
  });
  const [otherName, setOtherName] = useState(said.other ?? (held?.provider && !(PROVIDERS as readonly string[]).includes(held.provider) ? held.provider : ""));
  const [authOpen, setAuthOpen] = useState(false);
  const [authKey, setAuthKey] = useState("");
  // an edit of a login that already has an authenticator code reads Added; the code is shown (Show, Remove) on the login's own page
  const keptCode = useVault((s) => editId !== undefined && s.codes.some((code) => code.login === editId));
  const [scanning, setScanning] = useState(false);
  // a site that came with the request (not one the person typed) is shown plainly above the fields, for the person to check before they save
  const [siteWasFilled] = useState(() => asked !== undefined && params.edit === undefined && (params.site ?? "").length > 0);
  const [shown, setShown] = useState(false);
  const [suggested, setSuggested] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  // an edit that moves a login with a saved password to another way in deletes that password: asked once, before it is written
  const [dropAsked, setDropAsked] = useState(false);
  const pickMethod = (next: SignInChoice) => {
    setMethod(next);
    setDropAsked(false);
    setErrors((now) => ({ ...now, provider: undefined, password: undefined }));
  };
  const siteRef = useRef<ComponentRef<typeof TextInput>>(null);
  const accountRef = useRef<ComponentRef<typeof TextInput>>(null);
  const passwordRef = useRef<ComponentRef<typeof TextInput>>(null);
  const keyRef = useRef<ComponentRef<typeof TextInput>>(null);
  // your Sylo covers its eyes while the password has the focus (shown or not)
  const cover = useCoverWhileFocused();
  // an edit keeps the username held when this is left blank, and the password too unless your Sylo asked for it (then it is typed again)
  const usesPassword = method === "password";
  const keepsPassword = editId !== undefined && !asked && held?.hasPassword !== false;
  const dropsPassword = editId !== undefined && held?.hasPassword === true && !usesPassword;
  const providerName = provider === OTHER_PROVIDER ? otherName.trim() : (provider ?? "");
  const authPreview = authKey.trim() ? useVault.getState().previewCode(authKey) : undefined;
  // a login holds an account, a password or both (the Vault's rule): the site and one of them
  const complete = site.trim().length > 0 && (editId !== undefined || account.trim().length > 0 || (usesPassword && password.length > 0));
  const footer = useVault((s) => (s.source === "sample" ? t`Prototype: nothing is encrypted yet.` : undefined));
  const [saving, setSaving] = useState(false);
  const lead = sentenceCase(name);
  const savingSite = siteTrimmed(siteFrom(site) ?? site.trim());
  const siteEnd = siteOwner(siteFrom(site) ?? site);
  const signsIn = signInWords({ method: method === "password" ? undefined : method, provider: providerName || undefined, hasPassword: false });
  // the site's icon is asked for once the address has stood still a moment, never for each half-typed name on the way to it
  const [iconSite, setIconSite] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setIconSite(siteFrom(site) ?? ""), ICON_AFTER_MS);
    return () => clearTimeout(t);
  }, [site]);
  // who answers a sign-in with it: starts on the person's last choice (else Ask me first), their pick after; an Edit has none (the login's page changes it)
  const lastChoice = useVault((s) => lastFills(s.logins));
  const [canConfirm, setCanConfirm] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    canConfirmWithPasskey()
      .then((can) => alive && setCanConfirm(can))
      .catch(() => alive && setCanConfirm(false));
    return () => {
      alive = false;
    };
  }, []);
  const [picked, setPicked] = useState<LoginFills | undefined>(undefined);
  // a request's "On its own" only preselects: addFills still asks the passkey check that names it, and writes `ask` on a device that cannot confirm
  const starts = said.fills ?? lastChoice;
  const choice = picked ?? starts;
  const showsFills = editId === undefined;

  const save = async (dropConfirmed = false) => {
    if (saving) return;
    const e: Errors = {};
    if (!siteFrom(site)) e.site = site.trim() ? t`Type the site’s address, like netflix.com.` : t`Type the site this login is for.`;
    if (!account.trim() && editId === undefined && !(usesPassword && password)) {
      e.account = usesPassword ? t`Type the email or username, or a password.` : t`Type the email or username you sign in with.`;
    }
    if (method === "social" && !providerName) e.provider = provider === OTHER_PROVIDER ? t`Type who the account is with.` : t`Pick who the account is with.`;
    if (authOpen && authKey.trim() && authPreview?.ok !== true) {
      e.key = authPreview && !authPreview.ok ? authPreview.message : t`Scan the site’s QR code, or type the key it shows.`;
    }
    // a login holds an account, a password or both: without its password it needs the account
    if (dropsPassword && !account.trim() && !held?.account) e.account = t`Type the email or username you sign in with. This login has no password after this.`;
    setErrors(e);
    const first = e.site ? siteRef : e.account ? accountRef : e.key ? keyRef : null;
    if (first || e.provider) {
      announce(e.site ?? e.account ?? e.provider ?? e.key, { assertive: true, shownIn: "live-region" });
      first?.current?.focus();
      return;
    }
    if (dropsPassword && !dropConfirmed) {
      setDropAsked(true);
      announce(t`Saving removes the password kept for this login. Remove it and save, or keep it.`, { assertive: true, shownIn: "alert" });
      return;
    }
    setSaving(true);
    // a request that ended while the person typed answers nothing: what they save now is their own
    const live = asked?.open() ? asked : undefined;
    if (live) {
      const domain = siteFrom(site) ?? site.trim();
      const checked = await live.check(editId ? t`Update your ${domain} login` : t`Save your ${domain} login`);
      if (checked !== "ok") {
        setSaving(false);
        if (checked === "failed") {
          setErrors({ form: t`Couldn’t check that it’s you. Try again.` });
          announce(t`Couldn’t check that it’s you. Try again.`, { assertive: true, shownIn: "alert" });
        }
        if (checked === "unable") {
          // no passkey check here: nothing is written, and the request waits for the person's phone
          live.unable();
          setErrors({ form: unableToSave(OS) });
          announce(unableToSave(OS), { assertive: true, shownIn: "alert" });
        }
        return;
      }
    }
    // "On its own" is the person's alone to give: written only after their passkey confirms it, in a check of its own (a request's check does not name it)
    const given = editId === undefined ? await addFills({ choice, canConfirm, site: siteFrom(site) ?? site.trim() }) : { ok: true as const };
    if (!given.ok) {
      setSaving(false);
      const notice = checkNotice(given.why, OS);
      setErrors({ form: notice });
      announce(notice, { assertive: true, shownIn: "alert" });
      return;
    }
    const fills = given.fills;
    const vault = useVault.getState();
    const key = authOpen ? authKey.trim() : "";
    const typed = { choice: method, account, password, provider: method === "social" ? providerName : "" };
    const kept = editId ? await vault.editLogin(editId, editedLogin(site, typed, dropsPassword)) : await vault.keepLogin(newLogin(site, typed, key, fills));
    // an edit keeps its authenticator beside it too
    const edited = editId && kept.ok && key ? await vault.keepCode({ site: kept.login.site.domain, key, login: editId }) : undefined;
    setSaving(false);
    if (!kept.ok) {
      setErrors({ [kept.field]: kept.message });
      announce(kept.message, { assertive: true, shownIn: kept.field === "form" ? "alert" : "live-region" });
      if (kept.field === "site") siteRef.current?.focus();
      if (kept.field === "account") accountRef.current?.focus();
      if (kept.field === "password") passwordRef.current?.focus();
      if (kept.field === "key") keyRef.current?.focus();
      return;
    }
    // handed to your Vault: this form forgets them now
    setPassword("");
    setAuthKey("");
    haptic("success");
    const codeProblem = kept.codeProblem ?? (edited && !edited.ok ? edited.message : undefined);
    const domain = kept.login.site.domain;
    const saidLogin = editId ? t`Updated your ${domain} login.` : t`Saved your ${domain} login.`;
    announce(codeProblem ? `${saidLogin} ${codeProblem}` : saidLogin);
    // only now, with the login written
    live?.done();
    if (router.canGoBack()) router.back();
  };

  // a strong password in the field, in view so the person sees what is saved, and theirs to change
  const suggest = () => {
    setPassword(suggestPassword());
    setShown(true);
    setSuggested(true);
    setErrors((now) => ({ ...now, password: undefined }));
    announce(t`A strong password is in the field. You can change it.`);
  };

  // the Vault can finish loading after this page opened as an Add: then it is an Edit, whose form has no Suggest, so a suggestion made meanwhile goes
  useEffect(() => {
    if (editId === undefined) return;
    setPassword((now) => (suggested ? "" : now));
    setSuggested(false);
  }, [editId, suggested]);

  const notNow = () => {
    asked?.notNow();
    if (router.canGoBack()) router.back();
  };

  // the dev script calls the latest handler
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  });
  useEffect(() => {
    if (!__DEV__) return;
    const ts: ReturnType<typeof setTimeout>[] = [];
    if (params.state === "invalid") ts.push(setTimeout(() => void saveRef.current(), 600));
    if (params.autoplay === "1") {
      ts.push(setTimeout(() => setSite(SAMPLE.site), 900));
      ts.push(setTimeout(() => setAccount(SAMPLE.account), 1500));
      ts.push(setTimeout(() => setPassword(SAMPLE.password), 2100));
      ts.push(setTimeout(() => void saveRef.current(), 3000));
    }
    return () => ts.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <SettingsPage title={editId ? t`Edit a login` : t`Add a login`} footer={footer}>
      <View style={styles.form}>
        {siteWasFilled && site.trim().length > 0 ? (
          <View style={styles.named} accessibilityRole="summary">
            <Text variant="headline" numberOfLines={2} selectable>
              {t`Saving a login for ${savingSite}`}
            </Text>
            <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out">
              {lastWordsTogether(t`${lead} filled in the site. Check it’s the one you mean, or change it below.`)}
            </Text>
          </View>
        ) : null}
        <Field
          ref={siteRef}
          label={t`Site`}
          // the site's own icon once an address is typed (./SiteIcon), so the person sees which site they mean
          {...(iconSite ? { leading: <SiteIcon domain={iconSite} size={24} /> } : {})}
          value={site}
          onChangeText={(t) => {
            setSite(t);
            if (errors.site) setErrors({ ...errors, site: undefined });
          }}
          error={errors.site}
          // a long address shows its start in the box: its end, where it really is, is said under it
          helper={siteIsLong(siteFrom(site) ?? site) ? t`This address ends in ${siteEnd}.` : undefined}
          placeholder={t`netflix.com`}
          keyboardType="url"
          textContentType="URL"
          autoComplete="url"
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={() => accountRef.current?.focus()}
        />
        <Field
          ref={accountRef}
          label={t`Email or username`}
          value={account}
          onChangeText={(t) => {
            setAccount(t);
            if (errors.account) setErrors({ ...errors, account: undefined });
          }}
          error={errors.account}
          textContentType="username"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={() => passwordRef.current?.focus()}
        />
        <View style={styles.gap8}>
          <Text variant="footnote" color="secondary" style={styles.say}>
            <Trans>Signs in with</Trans>
          </Text>
          <Methods methods={offeredMethods(held?.method)} value={method} onChange={pickMethod} />
        </View>
        {usesPassword ? (
          <>
            <Field
              ref={passwordRef}
              label={keepsPassword ? t`New password (blank keeps it)` : t`Password (optional)`}
              value={password}
              onChangeText={(t) => {
                setPassword(t);
                if (errors.password) setErrors({ ...errors, password: undefined });
              }}
              error={errors.password}
              helper={keepsPassword ? undefined : t`Leave it empty if the site has no password.`}
              secureTextEntry={!shown}
              {...cover}
              textContentType="password"
              autoComplete="current-password"
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              returnKeyType="done"
              onSubmitEditing={() => void save()}
              trailing={
                <PressableScale
                  onPress={() => setShown((s) => !s)}
                  haptic="select"
                  pressScale="pressSmall"
                  accessibilityRole="button"
                  accessibilityLabel={shown ? t`Hide password` : t`Show password`}
                  style={styles.show}
                >
                  <Text variant="subheadline.strong" style={{ color: colors.accent.text }}>
                    {shown ? t`Hide` : t`Show`}
                  </Text>
                </PressableScale>
              }
            />
            {/* not on an Edit: that form never reads the saved password back, so a suggestion saved there would replace the only copy of the real one */}
            {editId === undefined ? (
              <PressableScale
                onPress={suggest}
                haptic="select"
                pressScale="pressSmall"
                accessibilityRole="button"
                accessibilityLabel={suggested ? t`Suggest another strong password` : t`Suggest a strong password`}
                style={styles.suggest}
              >
                <Text variant="subheadline.strong" style={{ color: colors.accent.text }}>
                  {suggested ? t`Suggest another` : t`Suggest a strong password`}
                </Text>
              </PressableScale>
            ) : null}
          </>
        ) : (
          <>
            {method === "social" ? (
              <Providers
                provider={provider}
                onProvider={(name) => {
                  setProvider(name);
                  setErrors((now) => ({ ...now, provider: undefined }));
                }}
                other={otherName}
                onOther={(text) => {
                  setOtherName(text);
                  setErrors((now) => ({ ...now, provider: undefined }));
                }}
                error={errors.provider}
              />
            ) : null}
            <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={styles.say}>
              {lastWordsTogether(SAYS[method])}
            </Text>
          </>
        )}
        <Group>
          <Row
            leading={
              <View style={[styles.plate, { backgroundColor: colors.bg.muted }]}>
                <SymbolView name={AUTH_ICON} size={18} tintColor={colors.text.primary} />
              </View>
            }
            title={t`Authenticator code`}
            {...authenticatorRow({ open: authOpen, typed: authKey.trim().length > 0, kept: keptCode })}
            expanded={authOpen}
            onPress={() => setAuthOpen((open) => !open)}
            accessibilityHint={t`Keeps the site’s two-factor key with this login`}
          />
        </Group>
        {authOpen ? (
          <View style={styles.gap16}>
            {CAN_SCAN_KEY ? (
              scanning ? (
                <ScanKey
                  onKey={(scanned) => {
                    setAuthKey(scanned);
                    setScanning(false);
                    haptic("select");
                  }}
                />
              ) : (
                <Button
                  variant="secondary"
                  label={t`Scan the QR code`}
                  onPress={() => setScanning(true)}
                  haptic="select"
                  accessibilityHint={t`Opens the camera`}
                />
              )
            ) : null}
            <Field
              ref={keyRef}
              label={t`Or paste the key or the otpauth:// link`}
              value={authKey}
              onChangeText={(t) => {
                setAuthKey(t);
                if (errors.key) setErrors({ ...errors, key: undefined });
              }}
              error={errors.key ?? (authPreview && !authPreview.ok ? authPreview.message : undefined)}
              secureTextEntry
              autoCapitalize="characters"
              autoCorrect={false}
              spellCheck={false}
            />
            {authPreview?.ok ? (
              <Text variant="footnote" color="secondary" style={styles.say} accessibilityLiveRegion="polite">
                {authPreview.line}
              </Text>
            ) : null}
          </View>
        ) : null}
        {asked ? (
          <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={styles.formError}>
            {lastWordsTogether(usesPassword ? t`${lead} asked for this. The password is yours to choose.` : t`${lead} asked for this. Nothing else is needed.`)}
          </Text>
        ) : null}
        {showsFills ? (
          <FillsSwitch
            value={canConfirm === true ? choice : "ask"}
            onChange={setPicked}
            {...(canConfirm === false ? { note: readOnlyLine() } : {})}
            readOnly={canConfirm !== true}
          />
        ) : null}
        <ClaimNote text={authOpen ? (usesPassword ? goesBoth() : goesKey()) : usesPassword ? goesLogin() : goesAny()} />
        {errors.form ? (
          <Text variant="footnote" color="danger" accessibilityRole="alert" style={styles.formError}>
            {errors.form}
          </Text>
        ) : null}
        {dropAsked ? (
          <View style={styles.gap8} accessibilityRole="alert">
            <Text variant="footnote" color="secondary" style={styles.formError}>
              {t`Saving removes the password kept for this login. Signs in with: ${signsIn}.`}
            </Text>
            <Button label={t`Remove the password and save`} onPress={() => void save(true)} haptic={null} loading={saving} style={styles.save} />
            <Button variant="ghost" label={t`Keep the password`} onPress={() => pickMethod("password")} haptic={null} />
          </View>
        ) : (
          <Button
            label={editId ? t`Save changes` : t`Save login`}
            onPress={() => void save()}
            haptic={null}
            loading={saving}
            dimmed={!complete}
            accessibilityHint={t`Saves it to your Vault`}
            style={styles.save}
          />
        )}
        {asked ? <Button variant="ghost" label={t`Not now`} onPress={notNow} haptic={null} /> : null}
      </View>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  form: { marginTop: BLOCK_AIR, gap: 16 },
  gap8: { gap: 8 },
  gap16: { gap: 16 },
  // the form's own words sit on the fields' edge, as their labels do
  say: { marginHorizontal: 0 },
  plate: { width: 36, height: 36, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  // the Show toggle keeps a 44 pt target inside the field's row, as the sign-in card's
  show: { minHeight: 44, minWidth: 44, justifyContent: "center", alignItems: "center", marginEnd: -6 },
  // a 44 pt target, set in line with the field's text
  suggest: { minHeight: 44, justifyContent: "center", marginTop: -12, marginBottom: -8, alignSelf: "flex-start" },
  save: { marginTop: 4 },
  formError: { marginHorizontal: 16 },
  named: { marginHorizontal: 16, gap: 4 },
  methods: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
