/**
 * Add a bucket, on the computer that keeps the Sylo: the app's one detail panel (@/ui/DetailSheet), a bottom sheet on a phone-sized window and a card on a wide one.
 *
 *   Add a bucket
 *   Keep your Drive's files in a storage bucket you pay for, such as Wasabi, Backblaze B2 or Cloudflare R2. Files are sealed on this computer ...
 *   ( Wasabi | Backblaze B2 | Cloudflare R2 | Other )
 *   Endpoint · Bucket · Region · Access key · Secret key · Give Sylo up to (GB) · Name
 *   ( Check and add )   ( Cancel )
 *
 * Check and add has this computer try the bucket with a real test file (put, get, part of it, delete) before anything is kept, and says which step failed and why in
 * plain words; a failure adds nothing. The keys are held here only while the sheet is open and go to this computer's `drive_bucket_add` and nowhere else
 * (core/desktop/drive-buckets); the secret is a hidden field, never shown back, never logged.
 */

import { t } from "@lingui/core/macro";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { DriveBucketBridge, FieldCode } from "@/core/desktop/drive-buckets-commands";
import { duration, haptic, ms } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DetailSheet, Field, Segmented, Text } from "@/ui";
import {
  addLead,
  addTitle,
  canCheck,
  checkButton,
  checking,
  checkWords,
  type Draft,
  endpointFollowing,
  FIELD_OF,
  fieldsOf,
  firstDraft,
  keyHint,
  NAME_PLACEHOLDER,
  nothingAdded,
  PROVIDERS,
  type Provider,
  providerFill,
  providerLabel,
} from "./bucket";

/** What a failed check says: the step, the reason and, when a typed field was refused, the field it belongs to. */
interface Failure {
  readonly title: string;
  readonly reason: string;
  readonly field: (typeof FIELD_OF)[FieldCode];
}

export function BucketSheet({ bridge, onClose, onAdded }: { bridge: DriveBucketBridge; onClose: () => void; onAdded: () => void }) {
  useLanguageUpdates();
  const options = PROVIDERS.map((id) => ({ id, label: providerLabel(id) }));
  const [draft, setDraft] = useState<Draft>(() => firstDraft());
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const gone = useRef(false);
  useEffect(
    () => () => {
      gone.current = true;
      clearTimeout(timer.current);
    },
    [],
  );
  // the sheet fades (one beat), then it is let go, and with it the keys typed into it
  const close = (then?: () => void) => {
    if (leaving) return;
    setLeaving(true);
    timer.current = setTimeout(() => {
      onClose();
      if (then) requestAnimationFrame(then);
    }, ms(duration.quick));
  };
  const set = (change: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...change }));
    setFailure(undefined);
  };
  const choose = (provider: Provider) => {
    const fill = providerFill(provider);
    set({ provider, endpoint: fill.endpoint, region: fill.region });
  };
  const fields = fieldsOf(draft);
  const check = async () => {
    if (busy || fields === undefined) return;
    setBusy(true);
    setFailure(undefined);
    const answer = await bridge.add(fields);
    if (gone.current) return;
    if (answer.ok) {
      haptic("success");
      close(onAdded);
      return;
    }
    haptic("warning");
    const words = checkWords(answer);
    setFailure({ ...words, field: answer.step === "fields" ? FIELD_OF[answer.code] : undefined });
    setBusy(false);
  };
  const faulty = (name: NonNullable<Failure["field"]>) => (failure?.field === name ? failure.title : null);
  return (
    <DetailSheet
      label={addTitle()}
      leaving={leaving}
      onDismiss={() => (busy ? undefined : close())}
      header={
        <Text variant="title.2" accessibilityRole="header">
          {addTitle()}
        </Text>
      }
    >
      <View style={styles.body}>
        <Text variant="body" color="secondary">
          {addLead()}
        </Text>
        <Segmented label={t`Provider`} options={options} value={draft.provider} onChange={choose} disabled={busy} />
        <Field
          label={t`Endpoint`}
          value={draft.endpoint}
          onChangeText={(endpoint) => set({ endpoint })}
          placeholder={t`https://s3.example.com`}
          keyboardType="url"
          autoCapitalize="none"
          autoCorrect={false}
          editable={!busy}
          error={faulty("endpoint")}
          testID="bucket-endpoint"
        />
        <Field
          label={t`Bucket`}
          value={draft.bucket}
          onChangeText={(bucket) => set({ bucket })}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!busy}
          error={faulty("bucket")}
          testID="bucket-name"
        />
        <Field
          label={t`Region`}
          value={draft.region}
          onChangeText={(region) => set({ region, endpoint: endpointFollowing(draft.provider, draft, region) })}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!busy}
          error={faulty("region")}
          testID="bucket-region"
        />
        <Field
          label={t`Access key`}
          value={draft.keyId}
          onChangeText={(keyId) => set({ keyId })}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          editable={!busy}
          error={faulty("keys")}
          testID="bucket-key-id"
        />
        <Field
          label={t`Secret key`}
          value={draft.secret}
          onChangeText={(secret) => set({ secret })}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          editable={!busy}
          helper={keyHint()}
          testID="bucket-secret"
        />
        <Field
          label={t`Give Sylo up to (GB)`}
          value={draft.gigabytes}
          onChangeText={(gigabytes) => set({ gigabytes })}
          keyboardType="decimal-pad"
          placeholder="100"
          editable={!busy}
          error={faulty("capacity")}
          testID="bucket-capacity"
        />
        <Field
          label={t`Name`}
          value={draft.name}
          onChangeText={(name) => set({ name })}
          placeholder={NAME_PLACEHOLDER}
          maxLength={40}
          editable={!busy}
          error={faulty("name")}
          testID="bucket-label"
        />
        {failure ? (
          <View accessibilityRole="alert" style={styles.failure}>
            {failure.field === undefined ? (
              <Text variant="footnote" color="danger">
                {failure.title}
              </Text>
            ) : null}
            {failure.field === undefined && failure.reason !== "" ? (
              <Text variant="footnote" color="secondary">
                {failure.reason}
              </Text>
            ) : null}
            <Text variant="footnote" color="secondary">
              {nothingAdded()}
            </Text>
          </View>
        ) : null}
        <View style={styles.acts}>
          <Button label={busy ? checking() : checkButton()} loading={busy} disabled={!canCheck(draft)} onPress={() => void check()} />
          <Button label={t`Cancel`} variant="ghost" disabled={busy} onPress={() => close()} />
        </View>
      </View>
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 14 },
  failure: { gap: 2 },
  acts: { gap: 8 },
});
