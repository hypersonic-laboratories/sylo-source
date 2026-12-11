/**
 * The optional billing address on the Add and Edit a card forms: where the card's bills go, kept sealed in the Vault with the card and filled
 * into a checkout's billing fields by the card's own device (never typed by Sylo). Empty is fine: the card is kept without one.
 *
 *   Billing address (optional)
 *   Street address   [ 123 Main St ]
 *   Apt, suite       [ Apt 4 ]            (optional)
 *   City             [ Springfield ]
 *   State or region  [ IL ]               (optional)
 *   ZIP or postal    [ 62701 ]            (optional)
 *   Country          [ United States ]
 *
 * An Edit never reads the old address back (it is shown only after the check on the card's page), so it says an empty one keeps what the card has,
 * and offers to remove it.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type ComponentRef, type RefObject, useRef } from "react";
import { Platform, StyleSheet, type TextInput, View } from "react-native";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, Field, Text } from "@/ui";
import { BILLING_MAX, type BillingInput } from "./billing";

export type BillingErrors = { line1?: string; city?: string; country?: string };

export type BillingRefs = {
  line1: RefObject<ComponentRef<typeof TextInput> | null>;
  city: RefObject<ComponentRef<typeof TextInput> | null>;
  country: RefObject<ComponentRef<typeof TextInput> | null>;
};

export function BillingFields({
  value,
  onChange,
  errors,
  refs,
  editing,
  removing,
  onRemoving,
  onDone,
}: {
  value: BillingInput;
  onChange: (next: BillingInput) => void;
  errors: BillingErrors;
  refs: BillingRefs;
  /** An Edit: what's typed here replaces the card's address, and empty keeps it. */
  editing: boolean;
  removing: boolean;
  onRemoving: (on: boolean) => void;
  onDone: () => void;
}) {
  useLanguageUpdates();
  const line2 = useRef<ComponentRef<typeof TextInput>>(null);
  const region = useRef<ComponentRef<typeof TextInput>>(null);
  const postal = useRef<ComponentRef<typeof TextInput>>(null);
  // an Edit shows no example address: next to the card's saved one it would read as the saved one
  const eg = (text: string) => (editing ? undefined : text);
  const set = (key: keyof BillingInput) => (text: string) => onChange({ ...value, [key]: text });
  return (
    <View style={styles.group} accessibilityRole="none">
      <Text variant="footnote" color="secondary" style={[styles.heading, styles.title]} accessibilityRole="header">
        <Trans>Billing address (optional)</Trans>
      </Text>
      {editing && !removing ? (
        <Text variant="footnote" color="tertiary" style={styles.heading}>
          <Trans>Leave these empty to keep the address already saved on this card.</Trans>
        </Text>
      ) : null}
      {removing ? (
        <View style={styles.removed}>
          <Text variant="footnote" color="secondary">
            <Trans>The saved billing address will be removed when you save.</Trans>
          </Text>
          <Button variant="ghost" label={t`Keep it`} onPress={() => onRemoving(false)} haptic={null} accessibilityHint={t`Keeps the saved billing address`} />
        </View>
      ) : (
        <>
          <Field
            ref={refs.line1}
            label={t`Street address`}
            maxLength={BILLING_MAX.line1}
            value={value.line1}
            onChangeText={set("line1")}
            error={errors.line1}
            placeholder={eg("123 Main St")}
            autoCapitalize="words"
            autoComplete="address-line1"
            textContentType="streetAddressLine1"
            returnKeyType="next"
            onSubmitEditing={() => line2.current?.focus()}
          />
          <Field
            ref={line2}
            label={t`Apt, suite (optional)`}
            maxLength={BILLING_MAX.line2}
            value={value.line2}
            onChangeText={set("line2")}
            placeholder={eg("Apt 4")}
            autoCapitalize="words"
            autoComplete="address-line2"
            textContentType="streetAddressLine2"
            returnKeyType="next"
            onSubmitEditing={() => refs.city.current?.focus()}
          />
          <Field
            ref={refs.city}
            label={t`City`}
            maxLength={BILLING_MAX.city}
            value={value.city}
            onChangeText={set("city")}
            error={errors.city}
            placeholder={eg("Springfield")}
            autoCapitalize="words"
            autoComplete={(Platform.OS === "web" ? "address-level2" : "postal-address-locality") as "postal-address-locality"}
            textContentType="addressCity"
            returnKeyType="next"
            onSubmitEditing={() => region.current?.focus()}
          />
          <View style={styles.pair}>
            <Field
              ref={region}
              label={t`State or region`}
              maxLength={BILLING_MAX.region}
              value={value.region}
              onChangeText={set("region")}
              placeholder={eg("IL")}
              autoCapitalize="characters"
              autoComplete={(Platform.OS === "web" ? "address-level1" : "postal-address-region") as "postal-address-region"}
              textContentType="addressState"
              returnKeyType="next"
              onSubmitEditing={() => postal.current?.focus()}
              style={styles.half}
            />
            <Field
              ref={postal}
              label={t`ZIP or postal code`}
              maxLength={BILLING_MAX.postal}
              value={value.postal}
              onChangeText={set("postal")}
              placeholder={eg("62701")}
              autoCapitalize="characters"
              autoComplete="postal-code"
              textContentType="postalCode"
              returnKeyType="next"
              onSubmitEditing={() => refs.country.current?.focus()}
              style={styles.half}
            />
          </View>
          <Field
            ref={refs.country}
            label={t`Country`}
            value={value.country}
            onChangeText={set("country")}
            error={errors.country}
            placeholder={eg("United States")}
            autoCapitalize="words"
            autoComplete="country"
            textContentType="countryName"
            returnKeyType="done"
            onSubmitEditing={onDone}
          />
          {editing ? (
            <Button
              variant="ghost"
              label={t`Remove the saved address`}
              onPress={() => onRemoving(true)}
              haptic={null}
              accessibilityHint={t`Removes it when you save`}
            />
          ) : null}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: 16, marginTop: 8 },
  // flush with the field labels above and below
  heading: { marginTop: 4 },
  title: { fontWeight: "600" },
  pair: { flexDirection: "row", gap: 12 },
  half: { flex: 1 },
  removed: { gap: 8 },
});
