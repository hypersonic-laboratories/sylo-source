// The iPhone's way to buy a plan on the web: a quiet row per plan, with the web's own price, in a group of its own under Restore purchases and the legal
// links, so the App Store's Subscribe stays the screen's one button. Drawn with the screen's own group and row, handed in, as every other row on the page.
import type { BillingOffer, OpenBillingState } from "@sylo/protocol/api/billing";
import type { SymbolViewProps } from "expo-symbols";
import type { ComponentType, ReactNode } from "react";
import { WEB_LINK_WORDS, webPlanRows } from "./words.ts";

/** What a row is drawn with: the settings rows' own props, those these rows use. */
export interface WebRowProps {
  readonly icon: SymbolViewProps["name"];
  readonly title: string;
  readonly line: string;
  readonly external: true;
  readonly onPress: () => void;
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly accessibilityHint: string;
}

/** The screen's own parts: its group, with a heading, and its row. */
export interface ScreenParts {
  readonly group: ComponentType<{ title: string; children: ReactNode }>;
  readonly row: ComponentType<WebRowProps>;
}

const BROWSER = { ios: "globe", android: "language", web: "language" } as const;

export function WebBillingRows({
  parts,
  offers,
  busy,
  onOpen,
}: {
  readonly parts: ScreenParts;
  readonly offers: OpenBillingState["offers"];
  /** What the screen is waiting on: an offer's row shows it, and the others wait for it. */
  readonly busy: string | undefined;
  readonly onOpen: (offer: BillingOffer) => void;
}): ReactNode {
  const rows = webPlanRows(offers);
  if (rows.length === 0) {
    return null;
  }
  const { group: Group, row: Row } = parts;
  return (
    <Group title={WEB_LINK_WORDS.group}>
      {rows.map((row) => (
        <Row
          key={row.offer}
          icon={BROWSER}
          title={row.title}
          line={row.line}
          external
          onPress={() => onOpen(row.offer)}
          busy={busy === row.offer}
          disabled={busy !== undefined && busy !== row.offer}
          accessibilityHint={WEB_LINK_WORDS.rowHint}
        />
      ))}
    </Group>
  );
}
