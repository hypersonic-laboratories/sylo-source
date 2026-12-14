// The iPhone's rows to buy on the web (./words.ts): one per plan the web has a price for, each with that price as Stripe holds it, never one typed.
import { describe, expect, test } from "vitest";
import { webPlanRows } from "./words.ts";

const OFFERS = { plus_month: { amount: 1999, currency: "usd" }, pro_month: { amount: 9999, currency: "usd" } };

describe("the rows to buy on the web", () => {
  test("name each plan and the web's own price a month", () => {
    expect(webPlanRows(OFFERS)).toEqual([
      { offer: "plus_month", title: "Plus on the web", line: "$19.99 a month at sylo.im" },
      { offer: "pro_month", title: "Pro on the web", line: "$99.99 a month at sylo.im" },
    ]);
  });

  test("follow the price Stripe gives, its currency and a whole amount included", () => {
    const rows = webPlanRows({ plus_month: { amount: 2000, currency: "usd" }, pro_month: { amount: 11499, currency: "eur" } });
    expect(rows.map((row) => row.line)).toEqual(["$20 a month at sylo.im", "€114.99 a month at sylo.im"]);
  });

  test("leave out a plan Stripe couldn't price, and have none when neither has a price", () => {
    expect(webPlanRows({ ...OFFERS, plus_month: null }).map((row) => row.offer)).toEqual(["pro_month"]);
    expect(webPlanRows({ plus_month: null, pro_month: null })).toEqual([]);
  });
});
