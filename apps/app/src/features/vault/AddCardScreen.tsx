/**
 * Add a card (Settings → Wallet → Add a card): straight into the Vault. The card you're making is drawn
 * above the form and fills in as you type: its brand (and its finish) once the number says it, the
 * digits you've typed, the expiry, the nickname.
 *
 *   ┌ Travel                    VISA ┐
 *   │ 4242 4242 ···· ····            │
 *   └ Expires 08/28 ─────────────────┘
 *   Card number   [ 4242 4242 4242 4242 ]
 *   Expires       [ 08/28 ]
 *   Name on card  [ Ana Lopez ]
 *   Nickname      [ Travel ]   (optional)
 *   Billing address (optional): street, apt, city, state, ZIP, country (./BillingFields.tsx), sealed with the card
 *   Sylo never keeps the security code. When a site asks for it, Sylo asks you.
 *   🔒 Your card details go only into your Vault. Sylo never reads them.
 *   [ Save card ]
 *
 * - Checked on Save: a number that isn't Visa, Mastercard or Amex says so; a typo (the Luhn
 *   check) says to check it; a past expiry says it has expired. The first such field takes focus.
 * - The number lives in this form's state until Save hands it to the Vault (the card store on this
 *   phone, sealed, or the sample pod), then it's cleared; the Vault's screens keep the brand and the
 *   last four (types.ts). The name on the card is the card's own, as a processor reads it.
 * - Number pads (no return key, so iOS keeps the pad): a whole, real number moves on to the expiry
 *   by itself, and a whole expiry to the nickname, as Wallet's form does.
 * - No security code here, ever (it's asked for once, when a site wants it, and erased: CvcRequest).
 *
 * Your Sylo can open it for the person (route params `request`, `edit`, and the prefill `nickname`; client protocol, rules 819 to 824,
 * ./requests.ts plans which). Then the title says Edit when `edit` names a card held here (its number and name stay sealed: the form shows them
 * as kept, with Replace to type new ones, and a Save that replaces neither keeps both as they are), Save first asks the device's own check of the person ("Save your Work Visa card"), and only after it writes and answers `done`.
 * A check that fails or is dismissed writes nothing and leaves the request open. "Not now" answers `declined`. A number typed stays in this
 * form and goes nowhere but the Vault.
 *
 * Dev: ?state=filled|invalid · ?autoplay=1 (types a sample card, the preview filling in, and saves it).
 */

import { t } from "@lingui/core/macro";
import { router, useLocalSearchParams } from "expo-router";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, type TextInput, useWindowDimensions, View } from "react-native";
import { inDesktopApp } from "@/core/platform/web-passkey";
import { announce, haptic, layout } from "@/design";
import { useDevReduceMotion } from "@/features/onboarding/useDevReduceMotion";
import { BLOCK_AIR } from "@/features/settings/page-air";
import { SettingsPage } from "@/features/settings/parts";
import { clockNow } from "@/features/things/time";
import { useLanguageUpdates } from "@/i18n/Provider";
import { sentenceCase, useAgentName } from "@/state/onboarding";
import { Button, Field, lastWordsTogether, Text } from "@/ui";
import { type BillingErrors, BillingFields } from "./BillingFields";
import { type BillingInput, billingFrom, defaultCountry, EMPTY_BILLING } from "./billing";
import { CardFace } from "./CardFace";
import { cardBrand, cardLength, digits, expired, formatExpiry, groupNumber, luhn, maskedNumber, parseExpiry } from "./format";
import { KeptField } from "./KeptField";
import { ClaimNote, goesCard } from "./parts";
import { useVault } from "./store";
import { unableToSave } from "./unable";
import { useVaultRequest } from "./useVaultRequest";

/** What the form says on a device with no passkey check: nothing was saved, and the next step for this kind of device. */
const OS = Platform.OS === "ios" || Platform.OS === "android" ? Platform.OS : inDesktopApp() ? "desktop" : "web";

type Errors = { number?: string; expires?: string; name?: string; form?: string } & BillingErrors;

/** A test number (it passes the Luhn check), for the dev states. */
const SAMPLE = {
  number: "4000056655665556",
  expires: "09/29",
  name: "Ana Lopez",
  nickname: "Groceries",
  billing: { line1: "123 Main St", line2: "", city: "Springfield", region: "IL", postal: "62701", country: "United States" },
};
const CARD_MAX = 360;

/** What the card face shows while you type: the digits so far, in the brand's groups, and bullets for the rest. */
function typedNumber(typed: string): string {
  const brand = cardBrand(typed);
  const d = digits(typed).slice(0, cardLength(brand));
  const sizes = brand === "Amex" ? [4, 6, 5] : [4, 4, 4, 4];
  let k = 0;
  return sizes
    .map((n) => {
      let g = "";
      for (let j = 0; j < n; j++, k++) g += k < d.length ? d[k] : "•";
      return g;
    })
    .join(" ");
}

export function AddCardScreen() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ state?: string; autoplay?: string; rm?: string; request?: string; edit?: string; nickname?: string }>();
  const asked = useVaultRequest(params.request);
  const editId = useVault((s) => (params.edit && s.cards.some((card) => card.id === params.edit) ? params.edit : undefined));
  useDevReduceMotion(params.rm);
  const { width: winW } = useWindowDimensions();
  const name = sentenceCase(useAgentName());
  const filled = __DEV__ && params.state === "filled";
  const invalid = __DEV__ && params.state === "invalid";
  const [number, setNumber] = useState(filled ? groupNumber(SAMPLE.number) : invalid ? "4242 4242 4242 4241" : "");
  // an edit starts from the expiry and nickname held; the number and the name stay sealed, shown as kept until Replace is pressed
  const held = params.edit ? useVault.getState().cards.find((card) => card.id === params.edit) : undefined;
  const [expires, setExpires] = useState(filled ? SAMPLE.expires : invalid ? "01/24" : (held?.expires ?? ""));
  const [holder, setHolder] = useState(filled ? SAMPLE.name : "");
  const [nickname, setNickname] = useState(filled ? SAMPLE.nickname : (params.nickname ?? held?.nickname ?? ""));
  // the country starts as this phone's region when the form knows its name; typing nothing else keeps the card without an address.
  // An edit starts empty: a filled country beside the card's saved address would read as the saved one.
  const [country] = useState(() => (params.edit ? "" : defaultCountry(Intl.DateTimeFormat().resolvedOptions().locale)));
  const [billing, setBilling] = useState<BillingInput>(filled ? { ...SAMPLE.billing } : { ...EMPTY_BILLING, country });
  const [removing, setRemoving] = useState(false);
  const [replaceNumber, setReplaceNumber] = useState(false);
  const [replaceName, setReplaceName] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);
  const sample = useVault((s) => s.cardSource === "sample");
  const numberRef = useRef<ComponentRef<typeof TextInput>>(null);
  const expiresRef = useRef<ComponentRef<typeof TextInput>>(null);
  const holderRef = useRef<ComponentRef<typeof TextInput>>(null);
  const nicknameRef = useRef<ComponentRef<typeof TextInput>>(null);
  const billingRefs = {
    line1: useRef<ComponentRef<typeof TextInput>>(null),
    city: useRef<ComponentRef<typeof TextInput>>(null),
    country: useRef<ComponentRef<typeof TextInput>>(null),
  };

  // an Edit keeps the number and the name sealed unless Replace was pressed: then they are checked as an Add checks them
  // (digits or a name already typed, when the form began as an Add and the card then loaded, count as a replacement: nothing typed is dropped)
  const keepNumber = editId !== undefined && held !== undefined && !replaceNumber && digits(number) === "";
  const keepName = editId !== undefined && !replaceName && holder.trim() === "";
  const brand = keepNumber ? (held?.brand ?? null) : cardBrand(number);
  const d = keepNumber ? "" : digits(number);
  // the card drawn above is the held one until a new number is typed in its place
  const faceHeld = editId !== undefined && held !== undefined && d.length === 0;
  const width = Math.min(winW - layout.gutter.compact * 2, CARD_MAX);
  const heldBrand = held?.brand ?? "";
  const heldLast4 = held?.last4 ?? "";
  const typedLast4 = d.slice(-4);
  const complete = (keepNumber || d.length >= 15) && expires.length === 5 && (keepName || holder.trim().length > 0);

  const save = async () => {
    if (saving) return;
    const e: Errors = {};
    if (keepNumber) {
      // kept sealed: nothing to check
    } else if (!d.length) e.number = replaceNumber ? t`Type the new number, or keep the one you have.` : t`Type the card’s number.`;
    else if (!brand) e.number = t`Sylo takes Visa, Mastercard and Amex for now.`;
    else if (d.length !== cardLength(brand) || !luhn(d)) e.number = t`That number doesn’t look right. Check it and try again.`;
    const exp = parseExpiry(expires);
    if (!exp) e.expires = t`Type the month and year, like 08/28.`;
    else if (expired(exp, clockNow())) e.expires = t`That card has expired.`;
    if (!keepName && !holder.trim()) e.name = replaceName ? t`Type the new name, or keep the one you have.` : t`Type the name as it’s printed on the card.`;
    const billed = removing ? { ok: true as const } : billingFrom(billing, country);
    if (!billed.ok) e[billed.field] = billed.message;
    const typedAddress = billed.ok ? billed.address : undefined;
    setErrors(e);
    const first = e.number
      ? numberRef
      : e.expires
        ? expiresRef
        : e.name
          ? holderRef
          : e.line1
            ? billingRefs.line1
            : e.city
              ? billingRefs.city
              : e.country
                ? billingRefs.country
                : null;
    if (first) {
      announce(e.number ?? e.expires ?? e.name ?? e.line1 ?? e.city ?? e.country, { assertive: true, shownIn: "live-region" });
      first.current?.focus();
      return;
    }
    setSaving(true);
    // a request that ended while the person typed answers nothing: what they save now is their own
    const live = asked?.open() ? asked : undefined;
    if (live) {
      const called = nickname.trim();
      const checked = await live.check(
        editId ? (called ? t`Update your ${called} card` : t`Update your card`) : called ? t`Save your ${called} card` : t`Save your card`,
      );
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
    const vault = useVault.getState();
    // an Edit that typed nothing keeps the address the card holds (undefined); removing says so (null)
    // a number or a name left kept is left out: the card store keeps the sealed one
    const input = {
      ...(keepNumber ? {} : { number: d }),
      expires,
      ...(keepName ? {} : { name: holder.trim() }),
      nickname,
      ...(removing ? { address: null } : typedAddress ? { address: typedAddress } : {}),
    };
    const kept = editId ? await vault.editCard(editId, input) : await vault.keepCard({ ...input, number: d, name: holder.trim() });
    setSaving(false);
    if (!kept.ok) {
      // a refusal of a part the form keeps sealed has nowhere to show: it opens that part to type again
      if (kept.field === "number") setReplaceNumber(true);
      if (kept.field === "name") setReplaceName(true);
      setErrors({ [kept.field === "address" ? "line1" : kept.field]: kept.message });
      announce(kept.message, { assertive: true, shownIn: kept.field === "form" ? "alert" : "live-region" });
      if (kept.field === "address") billingRefs.line1.current?.focus();
      else if (kept.field !== "form") (kept.field === "number" ? numberRef : kept.field === "expires" ? expiresRef : holderRef).current?.focus();
      return;
    }
    const card = kept.card;
    // handed to the Vault: this form forgets it now
    setNumber("");
    haptic("success");
    const cardBrandName = card.brand;
    const last4 = card.last4;
    announce(editId ? t`Updated ${{ brand: cardBrandName }} ending ${{ last4 }}.` : t`Saved ${{ brand: cardBrandName }} ending ${{ last4 }}.`);
    // only now, with the card written
    live?.done();
    if (router.canGoBack()) router.back();
  };

  const notNow = () => {
    asked?.notNow();
    if (router.canGoBack()) router.back();
  };

  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  });
  useEffect(() => {
    if (!__DEV__) return;
    const ts: ReturnType<typeof setTimeout>[] = [];
    if (invalid) ts.push(setTimeout(() => void saveRef.current(), 600));
    if (params.autoplay === "1") {
      // a person's rhythm: the number in fours, then the expiry, then a name
      for (let i = 1; i <= SAMPLE.number.length; i++) ts.push(setTimeout(() => setNumber(groupNumber(SAMPLE.number.slice(0, i))), 900 + i * 110));
      ts.push(setTimeout(() => setExpires(SAMPLE.expires), 3000));
      ts.push(setTimeout(() => setHolder(SAMPLE.name), 3300));
      ts.push(setTimeout(() => setNickname(SAMPLE.nickname), 3600));
      ts.push(setTimeout(() => void saveRef.current(), 4800));
    }
    return () => ts.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <SettingsPage title={editId ? t`Edit a card` : t`Add a card`} footer={sample ? t`Prototype: nothing is encrypted yet.` : undefined}>
      <View
        style={styles.preview}
        accessible
        accessibilityLabel={
          faceHeld && held
            ? t`A ${heldBrand} card ending ${heldLast4}`
            : brand
              ? d.length >= 4
                ? t`A ${brand} card ending ${typedLast4}`
                : t`A ${brand} card`
              : t`Your new card`
        }
      >
        <CardFace
          // the last four only once the number is whole (while typing, the number line shows the digits so far)
          card={{
            id: "new",
            brand: faceHeld && held ? held.brand : brand,
            last4: faceHeld && held ? held.last4 : d.length === cardLength(brand) ? d.slice(-4) : "",
            expires: expires || "MM/YY",
            nickname: nickname.trim() || undefined,
          }}
          width={width}
          // a kept number is drawn as the card's own dots and last four
          number={faceHeld ? undefined : typedNumber(number)}
        />
      </View>
      <View style={styles.form}>
        {editId ? (
          <Text variant="footnote" color="secondary" lineBreakStrategyIOS="push-out" style={styles.formError}>
            {lastWordsTogether(t`Your number and name stay locked in your Vault. Replace them only if they changed.`)}
          </Text>
        ) : null}
        <KeptField
          inputRef={numberRef}
          noun={t`card number`}
          masked={held ? maskedNumber(held.brand, held.last4) : "••••"}
          editing={editId !== undefined}
          replacing={!keepNumber}
          onReplace={() => setReplaceNumber(true)}
          onKeep={() => {
            setReplaceNumber(false);
            setNumber("");
            setErrors((prev) => ({ ...prev, number: undefined }));
          }}
          label={t`Card number`}
          value={number}
          onChangeText={(t) => {
            const next = groupNumber(t);
            setNumber(next);
            if (errors.number) setErrors({ ...errors, number: undefined });
            // whole and real: on to the expiry, as Wallet does (a number pad has no return key)
            const nd = digits(next);
            if (nd.length > d.length && nd.length === cardLength(cardBrand(nd)) && luhn(nd)) expiresRef.current?.focus();
          }}
          error={errors.number}
          placeholder="1234 5678 9012 3456"
          // no returnKeyType on a pad: with one, iOS swaps the number pad for the punctuation keyboard
          keyboardType="number-pad"
          textContentType="creditCardNumber"
          autoComplete="cc-number"
          inputStyle={styles.tabular}
        />
        <Field
          ref={expiresRef}
          label={t`Expires`}
          value={expires}
          onChangeText={(t) => {
            const next = formatExpiry(t);
            setExpires(next);
            if (errors.expires) setErrors({ ...errors, expires: undefined });
            // month and year in: on to the name
            if (next.length === 5 && next.length > expires.length) holderRef.current?.focus();
          }}
          error={errors.expires}
          placeholder={t`MM/YY`}
          keyboardType="number-pad"
          autoComplete="cc-exp"
          inputStyle={styles.tabular}
        />
        <KeptField
          inputRef={holderRef}
          noun={t`name on the card`}
          masked="••••••••••"
          editing={editId !== undefined}
          replacing={!keepName}
          onReplace={() => setReplaceName(true)}
          onKeep={() => {
            setReplaceName(false);
            setHolder("");
            setErrors((prev) => ({ ...prev, name: undefined }));
          }}
          label={t`Name on card`}
          value={holder}
          onChangeText={(t) => {
            setHolder(t);
            if (errors.name) setErrors({ ...errors, name: undefined });
          }}
          error={errors.name}
          placeholder={t`As it’s printed`}
          autoCapitalize="words"
          autoCorrect={false}
          textContentType="creditCardName"
          autoComplete="cc-name"
          returnKeyType="next"
          onSubmitEditing={() => nicknameRef.current?.focus()}
        />
        <Field
          ref={nicknameRef}
          label={t`Nickname (optional)`}
          value={nickname}
          onChangeText={setNickname}
          placeholder={t`Travel`}
          maxLength={24}
          returnKeyType="next"
          onSubmitEditing={() => billingRefs.line1.current?.focus()}
        />
        <BillingFields
          value={billing}
          onChange={(next) => {
            setBilling(next);
            if (errors.line1 || errors.city || errors.country) setErrors({ ...errors, line1: undefined, city: undefined, country: undefined });
          }}
          errors={errors}
          refs={billingRefs}
          editing={!!editId}
          removing={removing}
          onRemoving={setRemoving}
          onDone={() => void save()}
        />
        <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={styles.cvc}>
          {lastWordsTogether(t`Sylo never keeps the security code. When a site asks for it, ${name} asks you.`)}
        </Text>
        {asked ? (
          <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={styles.cvc}>
            {lastWordsTogether(t`${name} asked for this. You type the card yourself.`)}
          </Text>
        ) : null}
        <ClaimNote text={goesCard()} />
        {errors.form ? (
          <Text variant="footnote" color="danger" accessibilityRole="alert" style={styles.formError}>
            {errors.form}
          </Text>
        ) : null}
        <Button
          label={editId ? t`Save changes` : t`Save card`}
          onPress={() => void save()}
          haptic={null}
          dimmed={!complete}
          loading={saving}
          accessibilityHint={t`Saves it to your Vault`}
          style={styles.save}
        />
        {asked ? <Button variant="ghost" label={t`Not now`} onPress={notNow} haptic={null} /> : null}
      </View>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  preview: { alignItems: "center", paddingTop: BLOCK_AIR },
  form: { marginTop: BLOCK_AIR, gap: 16 },
  tabular: { fontVariant: ["tabular-nums"] },
  cvc: { marginHorizontal: 16 },
  save: { marginTop: 4 },
  formError: { marginHorizontal: 16 },
});
