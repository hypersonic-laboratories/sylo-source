/**
 * The parts an app's permission sheet, an installed app's detail page and the page of what comes with Sylo (a built-in app, skill or soul) are all drawn from, so the three read as one
 * family: the head (tile, name, line, source), a strip of facts, the tick and cross lists, a capability row (with Revoke where the person holds it), a key row. Hub parts underneath.
 */

import { t } from "@lingui/core/macro";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { Block, Sites } from "@/features/hub/detail-parts";
import { gutterFor } from "@/features/hub/gutter";
import { CheckIcon, ChevronRight, CloseIcon } from "@/features/hub/icons";
import { T } from "@/features/hub/look";
import { useLanguageUpdates } from "@/i18n/updates";
import { Button, PressableScale } from "@/ui";
import type { SheetCapability } from "./manifest";

export const GUTTER = gutterFor(false);

/** Tile at the start, then the name, the item's own line and where it came from. */
export function ItemHead({ tile, title, subtitle, source }: { tile: ReactNode; title: string; subtitle?: string | undefined; source: string }) {
  return (
    <View style={[styles.head, { paddingHorizontal: GUTTER }]}>
      {tile}
      <View style={styles.headWords}>
        <T kind="t2" accessibilityRole="header" testID="item-name">
          {title}
        </T>
        {subtitle === undefined || subtitle === "" ? null : (
          <T kind="sub" tone="secondary">
            {subtitle}
          </T>
        )}
        <T kind="foot" tone="tertiary">
          {source}
        </T>
      </View>
    </View>
  );
}

/** Three or so figures in a strip under the head (Sparks a week, room, last used). */
export function Facts({ facts }: { facts: readonly { key: string; value: string }[] }) {
  const { colors } = useTheme();
  return (
    <View style={{ paddingHorizontal: GUTTER, marginTop: 20 }}>
      <View style={[styles.facts, { backgroundColor: colors.bg.surface, boxShadow: `inset 0 0 0 1px ${colors.border.subtle}` } as object]} testID="item-facts">
        {facts.map((fact, i) => (
          <View
            key={fact.key}
            style={[styles.fact, i > 0 && { borderStartWidth: StyleSheet.hairlineWidth, borderStartColor: colors.separator }]}
            accessible
            accessibilityLabel={`${fact.key}, ${fact.value}`}
          >
            <T kind="cap" tone="tertiary" lines={1}>
              {fact.key}
            </T>
            <T kind="rowTitle" lines={2} align="center">
              {fact.value}
            </T>
          </View>
        ))}
      </View>
    </View>
  );
}

/** What the app can do (a tick) or cannot (a cross), one plain row each, in the Hub's Safety words. */
export function Lines({ heading, lines, mark, testID }: { heading: string; lines: readonly string[]; mark: "can" | "cannot"; testID: string }) {
  const { colors } = useTheme();
  if (lines.length === 0) return null;
  return (
    <Block title={heading} pad={GUTTER} testID={testID}>
      <View style={styles.lines}>
        {lines.map((line) => (
          <View key={line} style={styles.line}>
            <View style={styles.mark}>
              {mark === "can" ? <CheckIcon size={14} color={colors.status.successText} /> : <CloseIcon size={12} color={colors.status.dangerText} />}
            </View>
            <T kind="body" style={styles.lineText}>
              {line}
            </T>
          </View>
        ))}
      </View>
    </Block>
  );
}

/** What a screen reader says of one row: its words in the order the row has them, with what makes it sensitive first. */
function capabilityLabel(each: SheetCapability, state: string | undefined): string {
  const { label, why } = each;
  const lead = each.sensitive ? `${t`Sensitive`}. ` : "";
  return `${lead}${label}. ${why}${each.note === undefined ? "" : `. ${each.note}`}${state === undefined ? "" : `. ${state}`}`;
}

/** One capability: its name (marked when sensitive), the app's own reason, the sites or note; on an installed app's page also whether it is allowed, with Revoke. */
export function Capability({ each, held, onRevoke }: { each: SheetCapability; held?: boolean; onRevoke?: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const state = held === undefined ? undefined : held ? t`Allowed` : t`Not allowed`;
  const name = each.label;
  return (
    <View style={styles.item} accessible={onRevoke === undefined} accessibilityLabel={capabilityLabel(each, state)} testID={`grant-capability-${each.api}`}>
      <View style={styles.itemTop}>
        <T kind="rowTitle" style={styles.grow}>
          {each.label}
        </T>
        {each.sensitive ? (
          <View style={[styles.pill, { backgroundColor: colors.status.warningSubtle }]}>
            <T kind="cap" tone="warning">
              {t`Sensitive`}
            </T>
          </View>
        ) : null}
      </View>
      <T kind="sub" tone="secondary">
        {each.why}
      </T>
      {each.sites !== undefined ? (
        <Sites sites={each.sites} />
      ) : each.note === undefined ? null : (
        <T kind="foot" tone="tertiary">
          {each.note}
        </T>
      )}
      {state === undefined ? null : (
        <View style={styles.itemTop}>
          <T kind="foot" tone={held === true ? "success" : "tertiary"} style={styles.grow}>
            {state}
          </T>
          {held === true && onRevoke !== undefined ? (
            <Button
              label={t`Revoke`}
              variant="danger"
              size="compact"
              block={false}
              onPress={onRevoke}
              accessibilityLabel={t`Revoke ${name}`}
              testID={`detail-revoke-${each.api}`}
            />
          ) : null}
        </View>
      )}
    </View>
  );
}

export interface KeyLine {
  readonly name: string;
  readonly label: string;
  readonly set: boolean;
}

function keyLabel(label: string, set: boolean): string {
  return set ? t`${label}. Set` : t`${label}. Not set`;
}

/** A key the app declares, Set or Not set, opening the Keys sheet when it can. */
export function KeyRow({ each, onPress }: { each: KeyLine; onPress: (() => void) | undefined }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const body = (
    <View style={styles.keyRow}>
      <T kind="rowTitle" style={styles.grow}>
        {each.label}
      </T>
      <T kind="sub" tone={each.set ? "success" : "tertiary"}>
        {each.set ? t`Set` : t`Not set`}
      </T>
      {onPress === undefined ? null : <ChevronRight color={colors.text.tertiary} />}
    </View>
  );
  return onPress === undefined ? (
    <View accessible accessibilityLabel={keyLabel(each.label, each.set)} testID={`grant-key-${each.name}`}>
      {body}
    </View>
  ) : (
    <PressableScale onPress={onPress} accessibilityRole="button" accessibilityLabel={keyLabel(each.label, each.set)} testID={`grant-key-${each.name}`}>
      {body}
    </PressableScale>
  );
}

export const itemStyles = StyleSheet.create({
  fill: { flex: 1 },
  helper: { marginTop: 10 },
});

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  head: { flexDirection: "row", alignItems: "center", gap: 16 },
  headWords: { flex: 1, minWidth: 0, gap: 2 },
  facts: { flexDirection: "row", borderRadius: 24, borderCurve: "continuous", paddingVertical: 14 },
  fact: { flex: 1, alignItems: "center", gap: 2, paddingHorizontal: 6 },
  lines: { gap: 10 },
  line: { flexDirection: "row", gap: 10, alignItems: "flex-start" },
  mark: { width: 14, height: 21, alignItems: "center", justifyContent: "center" },
  lineText: { flex: 1, minWidth: 0, lineHeight: 21 },
  item: { paddingHorizontal: 16, paddingVertical: 14, gap: 4 },
  itemTop: { flexDirection: "row", alignItems: "center", gap: 8 },
  pill: { borderRadius: 999, paddingHorizontal: 9, paddingVertical: 2 },
  keyRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, minHeight: 52 },
});
