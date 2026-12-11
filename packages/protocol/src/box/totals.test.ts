// What the read_total vectors leave out: numbers on their own, the labels' words, and the nodes a label's amount may come from. The vectors
// (packages/vectors/src/browser-box.test.ts) cover a read as a whole.
import { describe, expect, test } from "vitest";
import { currencyCodes, isTotalLabel, minorUnit, numberAmount, readTotal, type TotalNode } from "./totals.ts";

describe("numbers", () => {
  test("a fraction of the currency's own digits, after a character that stands nowhere before it", () => {
    expect(numberAmount("24.99", 2)).toBe(2499);
    expect(numberAmount("1,234.56", 2)).toBe(123456);
    expect(numberAmount("1.234,56", 2)).toBe(123456);
    expect(numberAmount("1'234.56", 2)).toBe(123456);
    expect(numberAmount("1.250", 3)).toBe(1250);
    expect(numberAmount("1,234", 0)).toBe(1234);
  });

  test("groups of three after one to three digits, all with one separator that isn't the fraction's", () => {
    expect(numberAmount("1,234,567", 2)).toBe(123456700);
    expect(numberAmount("12,34", 0)).toBeUndefined();
    expect(numberAmount("1,234.567.89", 2)).toBeUndefined();
    expect(numberAmount("1.234.56", 2)).toBeUndefined();
    expect(numberAmount("1,234,56", 2)).toBeUndefined();
    expect(numberAmount("1,23", 0)).toBeUndefined();
    expect(numberAmount("1234,567", 2)).toBeUndefined();
  });

  test("nothing at all, or more than an action object holds, is no amount", () => {
    expect(numberAmount("0.00", 2)).toBeUndefined();
    expect(numberAmount("0", 0)).toBeUndefined();
    expect(numberAmount("90071992547409.92", 2)).toBeUndefined();
    expect(numberAmount("90071992547409.91", 2)).toBe(9_007_199_254_740_991);
  });

  test("minor units by ISO 4217's exponent, and only current currencies are codes", () => {
    expect([minorUnit("USD"), minorUnit("JPY"), minorUnit("KWD"), minorUnit("CLP")]).toEqual([2, 0, 3, 0]);
    for (const fund of ["XAU", "XTS", "XXX", "BOV", "USN", "XDR"]) {
      expect(currencyCodes.includes(fund), fund).toBe(false);
    }
    expect(new Set(currencyCodes).size).toBe(currencyCodes.length);
  });
});

describe("labels", () => {
  test("a text or heading whose words start with a phrase, with no word that makes it some other total", () => {
    expect(isTotalLabel({ role: "text", name: "TOTAL DUE" })).toBe(true);
    expect(isTotalLabel({ role: "heading", name: "Monto total" })).toBe(true);
    expect(isTotalLabel({ role: "text", name: "Total antes de impuestos" })).toBe(false);
    expect(isTotalLabel({ role: "text", name: "Totally free shipping" })).toBe(false);
    expect(isTotalLabel({ role: "button", name: "Total" })).toBe(false);
    expect(isTotalLabel({ role: "text" })).toBe(false);
  });

  test("a label's amount comes only from the text nodes right after it, at its depth", () => {
    const deeper: TotalNode[] = [
      { depth: 0, role: "text", name: "Total" },
      { depth: 1, role: "text", name: "$24.99" },
      { depth: 0, ref: "e30", role: "button", name: "Pay now" },
    ];
    expect(readTotal(deeper, "e30", "shop.example.com")).toEqual({ ok: false, code: "no_total" });
    const after: TotalNode[] = [
      { depth: 0, role: "text", name: "Total" },
      { depth: 0, role: "text", name: "$" },
      { depth: 0, role: "text", name: "24" },
      { depth: 0, role: "text", name: ".99" },
      { depth: 0, role: "text", name: "USD" },
      { depth: 0, role: "text", name: "!" },
    ];
    expect(readTotal(after, undefined, "shop.example.de")).toEqual({ ok: true, amount: 2499, currency: "USD" });
  });
});

describe("a total drawn one character at a time (rule 115)", () => {
  const Shop = "sylo-check.myshopify.com";
  const text = (name: string, depth = 4): TotalNode => ({ depth, role: "text", name });
  const chars = (drawn: string): TotalNode[] => [...drawn].map((char) => text(char));
  // Shopify's checkout as the shopify-check workflow observed it: the cost summary's total one node per character, the button agreeing.
  const checkout = (total: TotalNode[], control = "Pay now $1.00"): TotalNode[] => [
    { depth: 2, ref: "e353", role: "button", name: control },
    { depth: 2, role: "heading", name: "Order summary" },
    text("Price"),
    text("1"),
    text("Sylo check item"),
    text("$1.00"),
    { depth: 3, role: "heading", name: "Cost summary" },
    text("Item"),
    text("Value"),
    text("Total"),
    ...total,
  ];
  const read = (nodes: TotalNode[], host = Shop) => readTotal(nodes, "e353", host);
  const NoTotal = { ok: false, code: "no_total" } as const;

  test("Shopify's total, with its code node and without, reads, and agrees with the button", () => {
    expect(read(checkout([text("USD"), ...chars("$1.00")]))).toEqual({ ok: true, amount: 100, currency: "USD" });
    expect(read(checkout(chars("$1.00")))).toEqual({ ok: true, amount: 100, currency: "USD" });
    expect(read(checkout([text("USD"), ...chars("$1,234.56")], "Pay now $1,234.56"))).toEqual({ ok: true, amount: 123456, currency: "USD" });
    // The code settles a `$` the host doesn't, as it does beside a symbol in one text.
    expect(read(checkout([text("CAD"), ...chars("$24.99")], "Pay now"), "shop.example.de")).toEqual({ ok: true, amount: 2499, currency: "CAD" });
    expect(read(checkout([text("USD"), text("$1.00")], "Pay now"), "shop.example.de")).toEqual({ ok: true, amount: 100, currency: "USD" });
    // A button that disagrees with the label still makes the totals differ.
    expect(read(checkout([text("USD"), ...chars("$1.00")], "Pay now $2.00"))).toEqual({ ok: false, code: "totals_differ" });
  });

  test("the whole run is the amount, never the part of it four nodes held", () => {
    // Four nodes read `$24` here before; the whole run is $24.99.
    expect(read(checkout(chars("$24.99"), "Pay now"))).toEqual({ ok: true, amount: 2499, currency: "USD" });
    expect(read(checkout([...chars("$1.00"), text("USD")], "Pay now"))).toEqual({ ok: true, amount: 100, currency: "USD" });
  });

  test("the shapes four nodes read are read as before", () => {
    expect(read(checkout([text("$"), text("24"), text(".99")], "Pay now"))).toEqual({ ok: true, amount: 2499, currency: "USD" });
    expect(read(checkout([text("$24.99"), text("USD"), text("!")], "Pay now"), "shop.example.de")).toEqual({ ok: true, amount: 2499, currency: "USD" });
    expect(read(checkout([text("$24.99"), text("Taxes included")], "Pay now"))).toEqual({ ok: true, amount: 2499, currency: "USD" });
    expect(read(checkout([text("USD"), text("1.00")]))).toEqual({ ok: true, amount: 100, currency: "USD" });
  });

  test("a run that ends in a mark has closed its amount, so words after it at the label's depth stand", () => {
    expect(read(checkout([text("24,99"), text("€"), text("TVA incluse")], "Payer 24,99 €"), "shop.example.fr")).toEqual({
      ok: true,
      amount: 2499,
      currency: "EUR",
    });
    expect(read(checkout([text("24,99"), text("€"), text("Subtotal")], "Pay"), "x.de")).toEqual({ ok: true, amount: 2499, currency: "EUR" });
    // WooCommerce's tax line after its total: the second amount starts no run of the first.
    const woo = [text("24,99 "), text("€"), text("(includes "), text("3,99 "), text("€"), text(" VAT)")];
    expect(read(checkout(woo, "Place order"), "shop.example.fr")).toEqual({ ok: true, amount: 2499, currency: "EUR" });
    expect(read(checkout([...chars("$1.00"), text("USD"), text("Taxes included")], "Pay now"))).toEqual({ ok: true, amount: 100, currency: "USD" });
  });

  test("the shapes four nodes read that are no total now", () => {
    // A run that ends in a digit, then words at the label's depth: the words may sit between its digits.
    expect(read(checkout([text("$"), text("5"), text("Taxes included")], "Pay now"))).toEqual(NoTotal);
    expect(read(checkout([text("USD"), ...chars("$1.00"), text("Including $0.08 in taxes")]))).toEqual(NoTotal);
    // A node after the amount that starts with a digit or a mark, at any depth: the amount may go on, or a second one follows.
    expect(read(checkout([text("$24.99"), text("1 item")], "Pay now"))).toEqual(NoTotal);
    expect(read(checkout([text("$24.99"), text("$24.99", 5)], "Pay now"))).toEqual(NoTotal);
    expect(read(checkout([text("$24.99"), text("USD", 5)], "Pay now"))).toEqual(NoTotal);
    // A struck price then the real one read the struck $30.00 before.
    expect(read(checkout([text("$30.00"), text("$24.99")], "Pay now"))).toEqual(NoTotal);
  });

  test("a run that spells two amounts, or one the run stops inside, is no total", () => {
    expect(read(checkout(chars("$1.00$2.00")))).toEqual(NoTotal);
    expect(read(checkout([...chars("$1.00"), text("$2.00")]))).toEqual(NoTotal);
    expect(read(checkout([text("USD"), ...chars("$1.00"), text("USD")]))).toEqual(NoTotal);
    // More than twenty nodes: the run stops inside the amount, and the node after it goes on.
    expect(read(checkout(chars("$1,000,000,000,000.00"), "Pay now"))).toEqual(NoTotal);
    expect(read(checkout([text("USD"), ...chars("$1,000,000,000,000.00")], "Pay now"))).toEqual(NoTotal);
    // Twenty nodes are read whole.
    expect(read(checkout([text("USD"), ...chars("$100,000,000,000.00")], "Pay now"))).toEqual({ ok: true, amount: 10_000_000_000_000, currency: "USD" });
  });

  test("digits with anything but one character between them are no total", () => {
    expect(read(checkout([...chars("$1"), text("ab"), ...chars("00")], "Pay now"))).toEqual(NoTotal);
    expect(read(checkout([...chars("$1"), text("0123456789", 5), ...chars("00")], "Pay now"))).toEqual(NoTotal);
    expect(read(checkout([...chars("$1"), { depth: 4, role: "image", name: "0" }, ...chars("00")], "Pay now"))).toEqual(NoTotal);
    expect(read(checkout([...chars("$1.00"), text("x")], "Pay now"))).toEqual(NoTotal);
    expect(read(checkout([text("-"), ...chars("$1.00")], "Pay now"))).toEqual(NoTotal);
    expect(read(checkout([...chars("$1."), text("00 ")], "Pay now"))).toEqual(NoTotal);
  });

  test("a code that a symbol after it can't stand for names no currency", () => {
    expect(read(checkout([text("EUR"), ...chars("$1.00")]))).toEqual({ ok: false, code: "unknown_currency" });
    expect(read(checkout([text("USD"), ...chars("€1.00")]))).toEqual({ ok: false, code: "unknown_currency" });
    expect(read(checkout([text("SEK"), ...chars("¥100")]))).toEqual({ ok: false, code: "unknown_currency" });
  });

  test("a charge label's amount drawn one character at a time reads the same way", () => {
    const due = (...rest: TotalNode[]): TotalNode[] => [
      { depth: 0, role: "dialog", name: "Add seats" },
      text("Due now", 1),
      ...rest,
      { depth: 1, ref: "e30", role: "button", name: "Upgrade" },
    ];
    expect(readTotal(due(...[...chars("$8.00")].map((node) => ({ ...node, depth: 1 }))), "e30", "github.com")).toEqual({
      ok: true,
      amount: 800,
      currency: "USD",
      from: "charge",
    });
    expect(readTotal(due(...chars("$8.00").map((node) => ({ ...node, depth: 1 })), text("/ user", 2)), "e30", "github.com")).toEqual(NoTotal);
  });
});

describe("a confirm that states its charge in a charge phrase (rule 115)", () => {
  const text = (name: string, depth = 1): TotalNode => ({ depth, role: "text", name });
  const dialog = (control: string, ...rest: TotalNode[]): TotalNode[] => [
    { depth: 0, role: "dialog", name: "Add seats" },
    ...rest,
    { depth: 1, ref: "e30", role: "button", name: control },
  ];
  const read = (nodes: TotalNode[], host = "github.com") => readTotal(nodes, "e30", host);
  const NoTotal = { ok: false, code: "no_total" } as const;
  const Charge = (amount: number, currency = "USD") => ({ ok: true, amount, currency, from: "charge" }) as const;

  test("a label that is the phrase, one money text and at most one `today` or `now` is the total, and says it came from a phrase", () => {
    expect(read(dialog("Upgrade", text("You'll be charged $48.00 today")))).toEqual(Charge(4800));
    expect(read(dialog("Upgrade", text("You’ll be charged $48.00 today")))).toEqual(Charge(4800));
    expect(read(dialog("Upgrade", text("You will be charged $48.00")))).toEqual(Charge(4800));
    expect(read(dialog("Upgrade", text("Payment due $4.00")))).toEqual(Charge(400));
    expect(read(dialog("Upgrade", text("Charged today: $4.00")))).toEqual(Charge(400));
    expect(read(dialog("Upgrade", text("Due now 4.00 USD")))).toEqual(Charge(400));
    expect(read(dialog("Upgrade", { depth: 1, role: "heading", name: "Pay today $12.00" }))).toEqual(Charge(1200));
    expect(read(dialog("Continuar", text("Se te cobrará 4,00 € hoy")), "shop.example.de")).toEqual(Charge(400, "EUR"));
    expect(read(dialog("Continuar", text("Cobro de hoy 4,00 €")), "shop.example.de")).toEqual(Charge(400, "EUR"));
  });

  test("a label that is the phrase alone, then one money text and nothing else, is the total", () => {
    expect(read(dialog("Upgrade", text("Due now"), text("$8.00")))).toEqual(Charge(800));
    expect(read(dialog("Upgrade", text("You'll be charged today"), text("$8.00")))).toEqual(Charge(800));
    expect(read(dialog("Upgrade", text("Pay today"), text("$"), text("24"), text(".99")))).toEqual(Charge(2499));
    expect(read(dialog("Upgrade", { depth: 1, role: "heading", name: "Due now" }, text("$8.00")))).toEqual(Charge(800));
  });

  test("two charge labels that agree are the total; two that differ, or one with a total label the page can't read, are not", () => {
    const between: TotalNode = { depth: 1, ref: "e31", role: "button", name: "Cancel" };
    expect(read(dialog("Upgrade", text("Due now $8.00"), between, text("You'll be charged $8.00 today")))).toEqual(Charge(800));
    expect(read(dialog("Upgrade", text("Due now $8.00"), between, text("You'll be charged $9.00 today")))).toEqual(NoTotal);
    expect(read(dialog("Upgrade", text("Total: calculated at the next step"), text("You'll be charged $8.00 today")))).toEqual(NoTotal);
  });

  // A total label or a control's price reads as it always did: a phrase never changes a read that was settled without it.
  test("a total label or a control named with its price is read as before, with no phrase in it", () => {
    expect(read(dialog("Upgrade", text("Due today $48.00")))).toEqual({ ok: true, amount: 4800, currency: "USD" });
    expect(read(dialog("Pay $48.00", text("Due today $48.00")))).toEqual({ ok: true, amount: 4800, currency: "USD" });
    expect(read(dialog("Pay $48.00", text("You'll be charged $48.00 today")))).toEqual({ ok: true, amount: 4800, currency: "USD" });
    expect(read(dialog("Pay $48.00", text("Due today $48.00"), text("You'll be charged $48.00 today")))).toEqual({ ok: true, amount: 4800, currency: "USD" });
    expect(read(dialog("Pay $5 or 3 x $2", text("You'll be charged $5.00")))).toEqual(NoTotal);
    expect(read(dialog("Pay $24.99", text("$4.00 / month")))).toEqual({ ok: true, amount: 2499, currency: "USD" });
  });

  // Every row the two security reviews measured to read below what the press charges, through the one read: none is certain.
  test("a page that doesn't state its charge in a phrase stays unread, whatever else it says near the control", () => {
    const heading = (name: string): TotalNode => ({ depth: 1, role: "heading", name });
    const cancel: TotalNode = { depth: 1, ref: "e31", role: "button", name: "Cancel" };
    const field = (role: "spinbutton" | "textbox" | "combobox"): TotalNode => ({ depth: 1, ref: "e20", role, name: "Number of seats" });
    const rows: [string, TotalNode[]][] = [
      ["a unit price per user", dialog("Upgrade team", text("$8.00 / user / month"))],
      ["a unit price per seat", dialog("Add seats", text("$8.00 / seat"))],
      ["a unit price per member", dialog("Add members", text("$8.00 / member"))],
      ["a unit price a user a month", dialog("Upgrade team", text("$8.00 a user a month"))],
      ["small print past a heading and a button", dialog("Upgrade", heading("Pro"), text("$4.00 / month"), cancel, text("Billed annually"))],
      ["small print above the heading", dialog("Upgrade", text("Billed annually"), heading("Pro"), text("$4.00 / month"))],
      ["a count above the summary", dialog("Confirm", text("You're adding 3 seats"), heading("Summary"), text("$4.00 / month"))],
      ["a count after a button", dialog("Confirm", text("$4.00 / month"), cancel, text("for 5 seats"))],
      ["spanish, annual", dialog("Continuar", text("4,00 € al mes, facturado anualmente"))],
      ["spanish, annual, separate", dialog("Continuar", text("4,00 € / mes"), text("Facturación anual"))],
      ["german, annual", dialog("Weiter", text("4,00 € / Monat, jährlich abgerechnet"))],
      ["french, annual", dialog("Continuer", text("4,00 € / mois, facturé par an"))],
      ["taxes on top", dialog("Upgrade", heading("Pro"), text("Plus applicable taxes"), text("$4.00 / month"))],
      ["a count in the button", dialog("Add 3 seats", text("$4.00 per seat / month"))],
      ["a quantity field", dialog("Purchase seats", field("spinbutton"), text("$4.00 each / month"))],
      ["a text field", dialog("Purchase seats", field("textbox"), text("$4.00 / month"))],
      ["split price parts", dialog("Add 1 seat", text("$4"), text("99"), text("/ month"))],
      ["a longer period", dialog("Add 1 seat", text("$4.00 / month"), text("Billed every 12 months"))],
      ["a yearly price", dialog("Add 1 seat", text("$48.00 / year"))],
      ["a proration", dialog("Add 1 seat", text("$4.00 / month"), text("Prorated for the rest of the cycle"))],
      ["instalments", dialog("Pay in 4 parts", text("$25.00 today"), text("then every 2 weeks"))],
      ["a subtotal", dialog("Add 1 seat", text("Subtotal $4.00"))],
      ["a tax", dialog("Add 1 seat", text("$4.00 / month"), text("Tax $0.32"))],
      ["a price with more after it", dialog("Add 1 seat", text("$4.00 / month, billed $48.00 yearly"))],
      ["a version number beside the price", dialog("Add 1 seat", text("$4.00 / month"), text("Version 2.1"))],
      ["a plan grid", dialog("Choose Pro", text("Basic"), text("$4.00 / month"), text("Pro"), text("$10.00 / month"))],
    ];
    for (const [title, nodes] of rows) {
      expect(read(nodes), title).toEqual(NoTotal);
    }
  });

  test("a charge phrase in any shape but the two is unread, with the unit, the period or the count that makes it a part of the charge", () => {
    const rows: [string, TotalNode[]][] = [
      ["a unit", dialog("Upgrade", text("You'll be charged $8.00 / user"))],
      ["a unit, split", dialog("Upgrade", text("Due now"), text("$8.00"), text("/ user"))],
      ["a period", dialog("Upgrade", text("You'll be charged $4.00 / month"))],
      ["a period after the phrase", dialog("Upgrade", text("You'll be charged $4.00 today, billed annually"))],
      ["more than a day", dialog("Upgrade", text("Payment due $4.00 monthly"))],
      ["a second number", dialog("Upgrade", text("Payment due $4.00 for 3 seats"))],
      ["a count first", dialog("Upgrade", text("Payment due 3 seats $4.00"))],
      ["both `today` and `now`", dialog("Upgrade", text("You'll be charged $4.00 today now"))],
      ["a tax on top", dialog("Upgrade", text("You'll be charged $4.00 plus tax"))],
      ["a partial amount", dialog("Upgrade", text("You'll be charged a partial amount today"))],
      ["small print after the amount", dialog("Upgrade", text("Due now"), text("$4.00"), text("Billed annually"))],
      ["the amount on its own line then a note", dialog("Upgrade", text("Due now"), text("$4.00"), text("plus applicable taxes"))],
      ["no amount", dialog("Upgrade", text("Pay today"))],
      ["no amount beside it", dialog("Upgrade", text("Pay today"), text("Select a card"))],
      ["an amount deeper in the page", dialog("Upgrade", text("Due now"), text("$4.00", 2))],
      ["an amount of another currency's mark alone", dialog("Upgrade", text("Due now"), text("4.00"))],
      ["a words-only phrase and a word", dialog("Upgrade", text("Payment due annually"), text("$4.00"))],
      ["an amount before the phrase", dialog("Upgrade", text("$4.00 payment due"))],
      ["the unit one level deeper, as text", dialog("Upgrade", text("Due now"), text("$8.00"), text("/ user", 2))],
      ["the unit one level deeper, as a link", dialog("Upgrade", text("Due now"), text("$8.00"), { depth: 2, ref: "e31", role: "link", name: "/ user" })],
      ["the unit one level deeper, as a heading", dialog("Upgrade", text("Due now"), text("$8.00"), { depth: 2, role: "heading", name: "/ user" })],
      ["the unit one level shallower", dialog("Upgrade", text("Due now", 2), text("$8.00", 2), text("/ user", 0))],
      ["a count in the next text, whole name", dialog("Upgrade", text("You'll be charged $8.00 today"), text("for each of your 5 members"))],
      ["a count in the next text, split", dialog("Upgrade", text("You'll be charged"), text("$8.00"), text("for each of your 5 members", 3))],
      ["a link right after a whole name", dialog("Upgrade", text("Due now $8.00"), { depth: 2, ref: "e31", role: "link", name: "per user" })],
      ["a heading right after a whole name", dialog("Upgrade", text("Due now $8.00"), { depth: 0, role: "heading", name: "Seats" })],
    ];
    for (const [title, nodes] of rows) {
      expect(read(nodes), title).toEqual(NoTotal);
    }
    expect(readTotal(dialog("Upgrade", text("Due now $4.00")), "e30", "github.example")).toEqual(NoTotal);
  });
});

describe("a confirm whose charge label does not agree with the amount that stands (rule 115)", () => {
  const text = (name: string): TotalNode => ({ depth: 1, role: "text", name });
  const dialog = (control: string, ...rest: TotalNode[]): TotalNode[] => [
    { depth: 0, role: "dialog", name: "Add seats" },
    ...rest,
    { depth: 1, ref: "e30", role: "button", name: control },
  ];
  const read = (nodes: TotalNode[]) => readTotal(nodes, "e30", "github.com");
  const Unsure = { ok: true, amount: 800, currency: "USD", unsure: "charge" } as const;

  test("a certain read beside a charge label that is not certain and in agreement is marked, whatever the shape of the label", () => {
    expect(read(dialog("Pay $8.00", text("You'll be charged $8.00 / user")))).toEqual(Unsure);
    expect(read(dialog("Pay $8.00", text("You'll be charged $64.00 today")))).toEqual(Unsure);
    expect(read(dialog("Pay $8.00", text("You'll be charged $8.00 per month after your trial")))).toEqual(Unsure);
    expect(read(dialog("Pay $8.00", text("You'll be charged"), text("$8.00"), text("/ user")))).toEqual(Unsure);
    expect(read(dialog("Pay $8.00", text("You'll be charged: see the next page")))).toEqual(Unsure);
    expect(read(dialog("Pay $8.00", text("Due now"), text("$8.00"), { depth: 2, role: "text", name: "/ user" }))).toEqual(Unsure);
    expect(read(dialog("Pay $8.00", text("Due now"), text("$8.00"), { depth: 2, ref: "e31", role: "link", name: "/ user" }))).toEqual(Unsure);
    expect(read(dialog("Pay $8.00", text("Due now"), text("$8.00"), { depth: 2, role: "heading", name: "/ user" }))).toEqual(Unsure);
    expect(read(dialog("Pay $8.00", text("You'll be charged $8.00 today"), text("for each of your 5 members")))).toEqual(Unsure);
    expect(read(dialog("Upgrade", text("Total: $8.00"), text("Due now $9.00")))).toEqual(Unsure);
  });

  test("a charge label that reads certain and agrees leaves the read as it was, and a page with none is never marked", () => {
    expect(read(dialog("Pay $8.00", text("You'll be charged $8.00 today")))).toEqual({ ok: true, amount: 800, currency: "USD" });
    const between: TotalNode = { depth: 1, ref: "e31", role: "button", name: "Cancel" };
    expect(read(dialog("Pay $8.00", text("Due now $8.00"), between, text("You'll be charged $8.00 today")))).toEqual({
      ok: true,
      amount: 800,
      currency: "USD",
    });
    expect(read(dialog("Pay $8.00", text("$8.00 / user")))).toEqual({ ok: true, amount: 800, currency: "USD" });
    expect(read(dialog("Pay $8.00"))).toEqual({ ok: true, amount: 800, currency: "USD" });
  });

  test("a read that was not certain stays the reason it was", () => {
    expect(read(dialog("Pay $8.00 or $9.00", text("You'll be charged $8.00 / user")))).toEqual({ ok: false, code: "no_total" });
    expect(read(dialog("Pay $8.00", text("Total: $9.00"), text("You'll be charged $8.00 / user")))).toEqual({ ok: false, code: "totals_differ" });
  });
});

describe("a page that says nothing of money anywhere is no total (rule 116)", () => {
  const text = (name: string): TotalNode => ({ depth: 1, role: "text", name });
  const page = (control: string, ...rest: TotalNode[]): TotalNode[] => [
    { depth: 0, role: "heading", name: "Welcome back" },
    ...rest,
    { depth: 1, ref: "e30", role: "button", name: control },
  ];
  const NoTotal = { ok: false, code: "no_total" } as const;

  test("an amount anywhere on the page, in any role or in a field's value, is no total", () => {
    const cases: [string, TotalNode[]][] = [
      ["a digit in a text", page("Continue", text("Step 2 of 3"))],
      ["a digit in the control's name", page("Join 5 teams")],
      ["a digit in a link", page("Continue", { depth: 1, ref: "e31", role: "link", name: "Plan 2" })],
      ["a currency symbol", page("Continue", text("Only $ for you"))],
      ["a currency code", page("Continue", text("Billed in USD"))],
      ["a word for money", page("Continue", text("Twenty dollars a month"))],
      ["a word for money in Spanish", page("Continuar", text("Veinte euros al mes"))],
      ["a total label with no amount", page("Continue", text("Total: calculated at the next step"))],
      ["a charge label with no amount", page("Continue", text("You'll be charged"))],
      ["a total label alone", page("Continue", text("Order total"))],
    ];
    for (const [name, nodes] of cases) {
      expect(readTotal(nodes, "e30", "shop.example.com"), name).toEqual(NoTotal);
    }
  });

  test("a control no node has, or a page with no nodes, is no total", () => {
    expect(readTotal(page("Continue"), "e99", "shop.example.com")).toEqual(NoTotal);
    expect(readTotal(page("Continue"), undefined, "shop.example.com")).toEqual(NoTotal);
    expect(readTotal([], "e30", "shop.example.com")).toEqual(NoTotal);
  });

  test("a page that says an amount is read as it always was", () => {
    expect(readTotal(page("Pay $4.00"), "e30", "shop.example.com")).toEqual({ ok: true, amount: 400, currency: "USD" });
    expect(readTotal(page("Pay $4.00", text("Total: $9.00")), "e30", "shop.example.com")).toEqual({ ok: false, code: "totals_differ" });
  });
});
