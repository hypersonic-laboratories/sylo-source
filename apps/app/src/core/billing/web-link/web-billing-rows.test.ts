// The iPhone's rows to the web billing (./web-billing-rows.tsx), as the screen's own group and rows draw them: a press opens that plan's page, and while
// one page is asked for, its row shows it and the other waits. features/settings/PlanScreen.render.test.ts draws them in a real browser.
import type { BillingOffer } from "@sylo/protocol/api/billing";
import type { ReactElement, ReactNode } from "react";
import { describe, expect, test } from "vitest";
import { type ScreenParts, WebBillingRows, type WebRowProps } from "./web-billing-rows.tsx";

const OFFERS = { plus_month: { amount: 1999, currency: "usd" }, pro_month: { amount: 9999, currency: "usd" } };

const parts: ScreenParts = { group: (_: { title: string; children: ReactNode }) => null, row: (_: WebRowProps) => null };

function drawn(fields: { offers?: typeof OFFERS | { plus_month: null; pro_month: null }; busy?: string }) {
  const opened: BillingOffer[] = [];
  const element = WebBillingRows({ parts, offers: fields.offers ?? OFFERS, busy: fields.busy, onOpen: (offer) => opened.push(offer) }) as ReactElement<{
    title: string;
    children: ReactElement<WebRowProps>[];
  }> | null;
  return { element, rows: element?.props.children.map((row) => row.props) ?? [], opened };
}

describe("the rows to the web billing", () => {
  test("are the screen's own group under its heading, with a row per plan that opens that plan's page in the browser", () => {
    const { element, rows, opened } = drawn({});
    expect(element?.type).toBe(parts.group);
    expect(element?.props.title).toBe("On the web");
    expect(rows.map((row) => [row.title, row.line, row.external, row.accessibilityHint])).toEqual([
      ["Plus on the web", "$19.99 a month at sylo.im", true, "Opens your browser to pay at sylo.im"],
      ["Pro on the web", "$99.99 a month at sylo.im", true, "Opens your browser to pay at sylo.im"],
    ]);
    for (const row of rows) {
      row.onPress();
    }
    expect(opened).toEqual(["plus_month", "pro_month"]);
  });

  test("show the page being asked for on its own row, and hold the other", () => {
    const { rows } = drawn({ busy: "pro_month" });
    expect(rows.map((row) => [row.busy, row.disabled])).toEqual([
      [false, true],
      [true, false],
    ]);
    expect(drawn({ busy: "portal" }).rows.map((row) => [row.busy, row.disabled])).toEqual([
      [false, true],
      [false, true],
    ]);
    expect(drawn({}).rows.map((row) => [row.busy, row.disabled])).toEqual([
      [false, false],
      [false, false],
    ]);
  });

  test("draw nothing, not even the heading, when the web has no price to name", () => {
    expect(drawn({ offers: { plus_month: null, pro_month: null } }).element).toBeNull();
  });
});
