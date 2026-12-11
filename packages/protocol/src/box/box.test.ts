// What the browser-box vectors can't say: budgets with a wait's seconds, the archive's limits, which refusals close a connection, and that an
// observation the box writes reads back whole. The vectors (packages/vectors/src/browser-box.test.ts) cover the rest.
import { describe, expect, test } from "vitest";
import { encodeBase64url } from "../base64url.ts";
import { browserCall } from "./checkout.ts";
import { BOX_MINOR, BOX_PING_WIRE, encodeFromBox, MAX_BOX_OPS, receiveBoxFrame } from "./frames.ts";
import { CONTENT_LINE, isActionable, readObservation } from "./observation.ts";
import {
  ADVANCING_GROUP_MINOR,
  ARCHIVE_PART_BYTES,
  BOX_CHROME_VIEW_LINE_MINOR,
  BOX_HAND_OVER_MS,
  BOX_MAX_THUMB_BYTES,
  BOX_VIEW_LINE_MINOR,
  BOX_WINDOW_LINES_MINOR,
  boxCallBudgetMs,
  boxCodes,
  boxCommandCode,
  boxOps,
  boxWindowLine,
  CHECKOUT_MINOR,
  CODE_GROUP_MINOR,
  COMPUTER_FOLDER_NAME,
  COMPUTER_HIDDEN_LIST,
  COMPUTER_JAIL_MINOR,
  COMPUTER_QUIET_BYTES,
  COMPUTER_RECEIVED_MINOR,
  checkBoxArgs,
  classifyBoxOp,
  coverDetail,
  coverPoint,
  definedBoxOps,
  FILL_MINOR,
  FRAMES_MINOR,
  fitsBoxArg,
  HOME_KEEP_MINOR,
  IDENTIFIER_STEP_MINOR,
  keysKind,
  MAX_ARCHIVE_BYTES,
  MAX_ARCHIVE_PARTS,
  MAX_CODE_PARTS,
  MAX_COMPUTER_HIDDEN,
  MAX_HOME_HEADER_BYTES,
  MIN_CODE_PARTS,
  observingOps,
  PAY_MINOR,
  PAY_PART_BYTES,
  pageActingOps,
  readBoxCheckout,
  readBoxComputerRun,
  readBoxFillEnded,
  readBoxFilled,
  readBoxFillOffer,
  readBoxHomeStatus,
  readBoxPayEnded,
  readBoxPayFulfilled,
  readBoxPayHeld,
  readBoxPayOffer,
  readBoxPressed,
  readBoxRead,
  readBoxWindowClosed,
  readBoxWindowOpened,
  readBoxWindowThumb,
  relayAddress,
  runReadOutside,
  VIEW_GRANT_MINOR,
  WINDOW_MINOR,
  WINDOW_VIEWS_MINOR,
  windowOps,
} from "./ops.ts";

describe("box ops", () => {
  test("a wait's budget is its base and its seconds; other ops' their base", () => {
    expect(boxCallBudgetMs("wait", { seconds: 30 })).toBe(40_000);
    expect(boxCallBudgetMs("click", { ref: "e1", role: "button" })).toBe(15_000);
    expect(boxCallBudgetMs("screenshot", {})).toBeUndefined();
  });

  test("a hand-over to the person has 40 seconds, to wait for another task's page load; a take-back keeps the base (rules 17 and 20)", () => {
    expect(boxCallBudgetMs("view_control", { view: "v1", control: "person" })).toBe(BOX_HAND_OVER_MS);
    expect(BOX_HAND_OVER_MS).toBe(40_000);
    expect(boxCallBudgetMs("view_control", { view: "v1", control: "sylo" })).toBe(10_000);
    expect(classifyBoxOp("view_control")?.budgetMs).toBe(10_000);
  });

  test("an archive's parts add up to its size, the largest in 1119 parts", () => {
    expect(MAX_ARCHIVE_PARTS).toBe(1119);
    expect(MAX_ARCHIVE_BYTES - ARCHIVE_PART_BYTES * (MAX_ARCHIVE_PARTS - 1)).toBe(7216);
    const part = (size: number, index: number, bytes: number) => ({
      part: index,
      parts: Math.ceil(size / ARCHIVE_PART_BYTES),
      size,
      format: "tar-1",
      data: encodeBase64url(new Uint8Array(bytes)),
    });
    expect(checkBoxArgs("logins_load", part(30_000, 2, 15_000))).toEqual({ ok: true });
    expect(checkBoxArgs("logins_load", part(30_000, 2, 14_999))).toEqual({ ok: false, code: "invalid_args" });
  });

  test("tells which argument is the wrong one", () => {
    expect(fitsBoxArg("open", "url", "https://www.example.com/")).toBe(true);
    expect(fitsBoxArg("open", "url", "http://www.example.com/")).toBe(false);
    expect(fitsBoxArg("open", "toString", "x")).toBe(false);
  });

  test("tells a key that navigates from one of the clipboard's and one that edits, whatever other modifiers it holds", () => {
    for (const keys of [
      "enter",
      "tab",
      "shift+tab",
      "escape",
      "up",
      "down",
      "left",
      "right",
      "home",
      "end",
      "page-up",
      "page-down",
      "ctrl+enter",
      "alt+left",
    ]) {
      expect(keysKind(keys), keys).toBe("navigation");
    }
    for (const keys of ["ctrl+c", "ctrl+x", "ctrl+v", "shift+ctrl+v", "alt+ctrl+c", "shift+delete", "ctrl+shift+delete"]) {
      expect(keysKind(keys), keys).toBe("clipboard");
    }
    for (const keys of ["a", "shift+a", "7", "shift+7", "/", "space", "backspace", "delete", "ctrl+a", "ctrl+z", "alt+v", "c", "shift+c"]) {
      expect(keysKind(keys), keys).toBe("editing");
    }
  });

  test("a call your Sylo stopped waiting for at its deadline is one it holds no result for: a change may have happened, a look was not answered (rule 63)", () => {
    // `deadline` is your Sylo's own answer (the commands spec, rule 86), never the box's.
    expect((boxCodes as readonly string[]).includes("deadline")).toBe(false);
    for (const op of ["click", "click_at", "drag", "type", "press", "open"]) {
      expect(boxCommandCode(op, "refused", "deadline"), op).toBe("interrupted");
    }
    for (const op of ["observe", "look", "tabs_list", "wait"]) {
      expect(boxCommandCode(op, "refused", "deadline"), op).toBe("browser_unreachable");
    }
  });

  test("the ops that act on the page are browser ops", () => {
    expect([...pageActingOps].every((op) => boxOps.includes(op))).toBe(true);
  });

  test("a read's result is an object of exactly its four members, and nothing else reads as one", () => {
    const read = { title: "Hedgehogs", url: "https://www.example.com/", text: "Hedgehogs\nThey eat beetles.", more: 0 };
    expect(readBoxRead(JSON.stringify(read))).toEqual(read);
    expect(readBoxRead(JSON.stringify({ ...read, more: 2 }))?.more).toBe(2);
    for (const text of [
      JSON.stringify({ ...read, extra: true }),
      JSON.stringify({ ...read, more: -1 }),
      JSON.stringify({ ...read, more: 1.5 }),
      JSON.stringify({ ...read, text: null }),
      JSON.stringify([read]),
      'Page: "Hedgehogs"',
    ]) {
      expect(readBoxRead(text), text).toBeUndefined();
    }
  });
});

describe("filling a sign-in", () => {
  const offer = {
    fill: "AAECAwQFBgcICQoLDA0ODw",
    key: "A".repeat(80),
    origin: "https://login.example.com",
    top: "https://www.example.com",
    field: "password",
    username: true,
  };

  test("a box of this module's minor runs the fill ops, its own ones", () => {
    expect(BOX_MINOR).toBeGreaterThanOrEqual(FILL_MINOR);
    for (const op of ["fill_offer", "fill", "fill_end"]) {
      expect(definedBoxOps.includes(op) && boxOps.includes(op), op).toBe(true);
      expect(classifyBoxOp(op)?.own, op).toBe(true);
    }
    expect(boxOps).toEqual(definedBoxOps);
  });

  test("the box's op table fits the most its hello may list", () => {
    expect(definedBoxOps.length).toBeLessThanOrEqual(MAX_BOX_OPS);
  });

  test("a fill is no page op the model's commands make, and its codes become internal errors", () => {
    expect(pageActingOps.has("fill")).toBe(false);
    expect(boxCommandCode("fill", "refused", "bad_seal")).toBe("internal_error");
    expect(boxCommandCode("fill_offer", "refused", "unsafe_frame")).toBe("internal_error");
  });

  test("an offer reads as its six members, a code's without a username field", () => {
    expect(readBoxFillOffer(JSON.stringify(offer))).toEqual(offer);
    expect(readBoxFillOffer(JSON.stringify({ ...offer, field: "code", username: false }))).toEqual({ ...offer, field: "code", username: false });
    for (const changed of [
      { ...offer, extra: 1 },
      { ...offer, field: "card" },
      { ...offer, field: "code" },
      { ...offer, origin: "https://login.example.com." },
      { ...offer, top: "https://192.0.2.1" },
      { ...offer, fill: "AAECAwQFBgcICQoLDA0OD" },
      { ...offer, key: "" },
      { ...offer, username: "yes" },
    ]) {
      expect(readBoxFillOffer(JSON.stringify(changed)), JSON.stringify(changed)).toBeUndefined();
    }
    expect(readBoxFillOffer("not json")).toBeUndefined();
  });

  test("a new password's offer says so: `new` is `true` or absent, only on a password's request, never beside a step, a code or a group", () => {
    expect(readBoxFillOffer(JSON.stringify({ ...offer, new: true }))).toEqual({ ...offer, new: true });
    expect(readBoxFillOffer(JSON.stringify(offer))?.new).toBeUndefined();
    for (const changed of [
      { ...offer, new: false },
      { ...offer, new: "true" },
      { ...offer, new: 1 },
      { ...offer, new: true, identifier: true },
      { ...offer, new: true, field: "code", username: false },
      { ...offer, new: true, field: "code", username: false, parts: 6 },
      { ...offer, new: true, extra: 1 },
    ]) {
      expect(readBoxFillOffer(JSON.stringify(changed)), JSON.stringify(changed)).toBeUndefined();
    }
  });

  test("a username step's offer says so from minor 37: `identifier` is `true` or absent, never beside a code or a username of false, and `step` takes `identifier` only", () => {
    expect(IDENTIFIER_STEP_MINOR).toBe(37);
    expect(BOX_MINOR).toBeGreaterThanOrEqual(IDENTIFIER_STEP_MINOR);
    expect(readBoxFillOffer(JSON.stringify({ ...offer, identifier: true }))).toEqual({ ...offer, identifier: true });
    expect(readBoxFillOffer(JSON.stringify(offer))).toEqual(offer);
    for (const changed of [
      { ...offer, identifier: false },
      { ...offer, identifier: "true" },
      { ...offer, identifier: true, field: "code", username: false },
      { ...offer, identifier: true, username: false },
      { ...offer, identifier: true, parts: 6 },
      { ...offer, identifier: true, extra: 1 },
    ]) {
      expect(readBoxFillOffer(JSON.stringify(changed)), JSON.stringify(changed)).toBeUndefined();
    }
    const call = { run: "run-7", ref: "e12", role: "textbox", name: "Email" };
    expect(checkBoxArgs("fill_offer", { ...call, step: "identifier" }, IDENTIFIER_STEP_MINOR)).toEqual({ ok: true });
    expect(checkBoxArgs("fill_offer", { ...call, step: "identifier" }, IDENTIFIER_STEP_MINOR - 1)).toEqual({ ok: false, code: "invalid_args" });
    for (const step of ["password", "code", "", "Identifier", true]) {
      expect(checkBoxArgs("fill_offer", { ...call, step }, IDENTIFIER_STEP_MINOR), String(step)).toEqual({ ok: false, code: "invalid_args" });
    }
    expect(checkBoxArgs("fill_offer", call, FILL_MINOR)).toEqual({ ok: true });
  });

  test("a paired Chrome's offer carries its signed key in `signed` with its `grant`, both base64url, and no `key`; the cloud box's carries `key` alone", () => {
    const grant = "AAECAwQFBgcICQoLDA0ODw";
    const { key, ...rest } = offer;
    const chrome = { ...rest, signed: key, grant };
    expect(readBoxFillOffer(JSON.stringify(chrome))).toEqual(chrome);
    expect(readBoxFillOffer(JSON.stringify({ ...chrome, field: "code", username: false, parts: 6 }))).toEqual({
      ...chrome,
      field: "code",
      username: false,
      parts: 6,
    });
    for (const changed of [
      { ...chrome, grant: "" },
      { ...chrome, grant: 7 },
      { ...chrome, grant: "not base64url!" },
      { ...chrome, grant: "A".repeat(2800) },
      { ...chrome, signed: "A".repeat(2800) },
      // never both members, never a grant beside a plain key, never a signed key without its grant
      { ...chrome, key },
      { ...offer, grant },
      { ...rest, signed: key },
      { ...rest, grant },
      rest,
    ]) {
      expect(readBoxFillOffer(JSON.stringify(changed)), JSON.stringify(changed)).toBeUndefined();
    }
  });

  test("a fill reads as the fields it typed into, and an end as its run", () => {
    expect(readBoxFilled('{"filled":2}')).toBe(2);
    expect(readBoxFilled('{"filled":1}')).toBe(1);
    for (const text of ['{"filled":0}', '{"filled":9}', '{"filled":2.5}', '{"filled":1,"run":"run-7"}', "[]"]) {
      expect(readBoxFilled(text), text).toBeUndefined();
    }
    expect(readBoxFillEnded('{"run":"run-7","ended":true}')).toBe("run-7");
    expect(readBoxFillEnded('{"run":"run-7","ended":false}')).toBeUndefined();
    expect(readBoxFillEnded('{"run":"run 7","ended":true}')).toBeUndefined();
  });

  test("a code group's offer reads with its parts, from 2 to 8, on a code's field alone (rules 130 to 133)", () => {
    expect(CODE_GROUP_MINOR).toBe(9);
    expect(CODE_GROUP_MINOR).toBeGreaterThan(WINDOW_MINOR);
    // Pages that move the focus on as each field fills, and a group's fields of no kind beside a code's, came after (rules 76, 132, 133).
    expect(ADVANCING_GROUP_MINOR).toBe(10);
    expect(ADVANCING_GROUP_MINOR).toBeGreaterThan(CODE_GROUP_MINOR);
    expect(ADVANCING_GROUP_MINOR).toBeLessThanOrEqual(BOX_MINOR);
    const group = { ...offer, field: "code", username: false, parts: 6 };
    expect(readBoxFillOffer(JSON.stringify(group))).toEqual(group);
    for (const parts of [MIN_CODE_PARTS, MAX_CODE_PARTS]) {
      expect(readBoxFillOffer(JSON.stringify({ ...group, parts }))).toEqual({ ...group, parts });
    }
    for (const changed of [
      { ...group, parts: 1 },
      { ...group, parts: 9 },
      { ...group, parts: "6" },
      { ...offer, parts: 6 },
    ]) {
      expect(readBoxFillOffer(JSON.stringify(changed)), JSON.stringify(changed)).toBeUndefined();
    }
    expect(readBoxFilled('{"filled":6}')).toBe(6);
    expect(readBoxFilled('{"filled":8}')).toBe(8);
    expect(boxCommandCode("fill", "refused", "code_parts")).toBe("internal_error");
  });
});

describe("paying at a recognised processor", () => {
  const PayOps = ["pay_offer", "pay_start", "pay_part", "pay_fulfill", "pay_end"];

  test("its own ops come with minor 5, and every box of this minor lists them", () => {
    expect(PAY_MINOR).toBeLessThanOrEqual(BOX_MINOR);
    for (const op of PayOps) {
      expect(definedBoxOps.includes(op) && boxOps.includes(op), op).toBe(true);
      expect(classifyBoxOp(op)?.own, op).toBe(true);
      expect(pageActingOps.has(op), op).toBe(false);
    }
    expect(boxCommandCode("pay_start", "refused", "unsafe_frame")).toBe("internal_error");
    expect(boxCommandCode("pay_fulfill", "refused", "bad_answer")).toBe("internal_error");
  });

  test("an offer reads as a pending payment, a processor no recogniser knows, or the merchant's own card field", () => {
    const offer = {
      pay: "AAECAwQFBgcICQoLDA0ODw",
      recogniser: "pay-example",
      host: "api.pay.example",
      frame: "https://js.pay.example",
      top: "https://shop.example.com",
    };
    expect(readBoxPayOffer(JSON.stringify(offer))).toEqual({ kind: "recognised", ...offer });
    expect(readBoxPayOffer('{"unrecognised":"checkout.processor.example"}')).toEqual({ kind: "unrecognised", host: "checkout.processor.example" });
    expect(readBoxPayOffer('{"own":true}')).toEqual({ kind: "own" });
    for (const changed of [
      { ...offer, extra: 1 },
      { ...offer, recogniser: "Pay" },
      { ...offer, host: "https://api.pay.example" },
      { ...offer, frame: "https://js.pay.example/elements" },
      { ...offer, pay: "short" },
      { unrecognised: "https://checkout.processor.example" },
      { unrecognised: "checkout.processor.example", top: "https://shop.example.com" },
      { own: false },
    ]) {
      expect(readBoxPayOffer(JSON.stringify(changed)), JSON.stringify(changed)).toBeUndefined();
    }
  });

  test("a held request reads as its size and parts, a fulfilment as its status, and an end as its payment", () => {
    expect(readBoxPayHeld('{"pay":"AAECAwQFBgcICQoLDA0ODw","size":15001,"parts":2}')).toEqual({ pay: "AAECAwQFBgcICQoLDA0ODw", size: 15001, parts: 2 });
    for (const text of ['{"pay":"AAECAwQFBgcICQoLDA0ODw","size":15001,"parts":1}', '{"pay":"AAECAwQFBgcICQoLDA0ODw","size":131073,"parts":9}', "{}"]) {
      expect(readBoxPayHeld(text), text).toBeUndefined();
    }
    expect(readBoxPayFulfilled('{"fulfilled":402}')).toBe(402);
    expect(readBoxPayFulfilled('{"fulfilled":99}')).toBeUndefined();
    expect(readBoxPayEnded('{"pay":"AAECAwQFBgcICQoLDA0ODw","ended":true}')).toBe("AAECAwQFBgcICQoLDA0ODw");
    expect(readBoxPayEnded('{"pay":"AAECAwQFBgcICQoLDA0ODw","ended":false}')).toBeUndefined();
  });

  test("an answer comes back in parts that add up, as an archive does", () => {
    const pay = "AAECAwQFBgcICQoLDA0ODw";
    const part = (bytes: number) => encodeBase64url(new Uint8Array(bytes));
    expect(checkBoxArgs("pay_fulfill", { pay, part: 1, parts: 2, size: PAY_PART_BYTES + 5, data: part(PAY_PART_BYTES) })).toEqual({ ok: true });
    expect(checkBoxArgs("pay_fulfill", { pay, part: 2, parts: 2, size: PAY_PART_BYTES + 5, data: part(5) })).toEqual({ ok: true });
    expect(checkBoxArgs("pay_fulfill", { pay, part: 2, parts: 2, size: PAY_PART_BYTES + 5, data: part(6) })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("pay_start", { pay, ref: "e3", role: "button" })).toEqual({ ok: true });
    expect(checkBoxArgs("pay_start", { pay, ref: "e3" })).toEqual({ ok: false, code: "invalid_args" });
  });
});

describe("box frames", () => {
  test("a refusal closes the connection until it is open, and only a version's afterwards", () => {
    expect(receiveBoxFrame("sylo", "hello", '{"v":1,"type":"host_result"}')).toMatchObject({ ok: false, close: true });
    expect(receiveBoxFrame("sylo", "open", '{"v":1,"type":"host_result"}')).toEqual({ ok: false, code: "invalid_frame", close: false });
    expect(receiveBoxFrame("sylo", "open", '{"v":2,"type":"ping"}')).toEqual({ ok: false, code: "unsupported_version", close: true });
    expect(receiveBoxFrame("box", "open", BOX_PING_WIRE)).toMatchObject({ ok: true, phase: "open" });
  });

  test("the keepalive is written exactly", () => {
    expect(encodeFromBox({ type: "ping" })).toBe(BOX_PING_WIRE);
  });
});

describe("observations", () => {
  test("reads back what the box writes, to the last node", () => {
    const nodes = Array.from({ length: 300 }, (_, n) => `  e${n + 1} link ${JSON.stringify(`Result ${n + 1}`)}`);
    const text = ['Page: "Results"', "URL: https://www.example.com/search?q=shoes", "Tabs:", "  t1 (this one)", CONTENT_LINE, ...nodes].join("\n");
    const read = readObservation(text);
    expect(read.ok && read.observation.nodes.length).toBe(300);
    expect(read.ok && read.observation.nodes[299]).toEqual({ depth: 0, ref: "e300", role: "link", name: "Result 300", states: [] });
  });

  test("reads filled only on a field whose value isn't written", () => {
    const page = (line: string): string => ['Page: "Sign in"', "URL: https://www.example.com/", "Tabs:", "  t1 (this one)", CONTENT_LINE, line].join("\n");
    for (const line of [
      '  e1 password "Password" [filled]',
      '  e2 textbox "Card number" [focused, required, filled]',
      '  e3 combobox "Expiry month" [collapsed, filled]',
    ]) {
      expect(readObservation(page(line)).ok, line).toBe(true);
    }
    expect(readObservation(page('  e1 password "Password" [filled]'))).toMatchObject({
      ok: true,
      observation: { nodes: [{ role: "password", states: ["filled"] }] },
    });
    for (const line of ['  e1 textbox "Email" = "ana@example.com" [filled]', '  e2 button "Sign in" [filled]', '  e3 password "Password" [filled, focused]']) {
      expect(readObservation(page(line)), line).toEqual({ ok: false, code: "not_an_observation" });
    }
  });

  test("knows which role words get refs", () => {
    expect(isActionable("button")).toBe(true);
    expect(isActionable("heading")).toBe(false);
  });
});

describe("presses the handler judges", () => {
  test("a click on a button, link or menu item names the control, in any language and with no word read", () => {
    for (const [role, name] of [
      ["button", "Comprar ahora"],
      ["link", "Prenota ora"],
      ["menuitem", "Send"],
      ["button", "Ver detalles"],
    ] as const) {
      const known = [{ ref: "e1", role, name }];
      expect(browserCall("click", { ref: "e1" }, known, known)).toEqual({
        ok: true,
        op: "click",
        args: { ref: "e1", role, name },
        press: { control: { role, name } },
      });
    }
  });

  test("Enter is judged with the control it lands on, Space only on a control or a box that may save, and nothing else is", () => {
    const known = [
      { ref: "e1", role: "textbox", name: "Email", states: ["focused"] },
      { ref: "e2", role: "button", name: "Réserver" },
      { ref: "e3", role: "checkbox", name: "Pay later" },
      { ref: "e4", role: "radio", name: "7:00 pm" },
      { ref: "e5", role: "switch", name: "Auto-renew" },
    ];
    // A modified Enter keeps its keys (it sends in a mail or chat app, where a plain Enter is a newline); a plain one has none.
    expect(browserCall("press", { keys: "ctrl+enter" }, known, known)).toMatchObject({
      ok: true,
      press: { key: "enter", keys: "ctrl+enter", control: { role: "textbox" } },
    });
    expect(browserCall("press", { keys: "shift+ctrl+enter" }, known, known)).toMatchObject({ press: { key: "enter", keys: "shift+ctrl+enter" } });
    expect(browserCall("press", { keys: "enter" }, known, known)).toMatchObject({ press: { key: "enter", control: { role: "textbox" } } });
    expect(browserCall("press", { keys: "enter" }, known, known)).not.toHaveProperty("press.keys");
    expect(browserCall("press", { keys: "space", ref: "e2" }, known, known)).toMatchObject({ ok: true, press: { key: "space", control: { role: "button" } } });
    expect(browserCall("press", { keys: "space", ref: "e3" }, known, known)).toMatchObject({ press: { key: "space", control: { role: "checkbox" } } });
    expect(browserCall("click", { ref: "e5" }, known, known)).toMatchObject({ press: { control: { role: "switch", name: "Auto-renew" } } });
    expect(browserCall("click", { ref: "e4" }, known, known)).not.toHaveProperty("press");
    expect(browserCall("press", { keys: "space", ref: "e4" }, known, known)).not.toHaveProperty("press");
    expect(browserCall("type", { ref: "e1", text: "a@example.com" }, known, known)).not.toHaveProperty("press");
  });

  test("a site's shortcut is judged: a key with Ctrl or Alt anywhere, or a key that types or deletes outside a text field", () => {
    const known = [
      { ref: "e1", role: "textbox", name: "Message" },
      { ref: "e2", role: "link", name: "Post", states: ["focused"] },
    ];
    expect(browserCall("press", { keys: "alt+s", ref: "e1" }, known, known)).toMatchObject({
      press: { key: "shortcut", keys: "alt+s", control: { role: "textbox" } },
    });
    expect(browserCall("press", { keys: "l" }, known, known)).toMatchObject({ press: { key: "shortcut", keys: "l", control: { role: "link" } } });
    expect(browserCall("press", { keys: "shift+3" }, known, known)).toMatchObject({ press: { key: "shortcut", keys: "shift+3" } });
    expect(browserCall("press", { keys: "delete" }, known, known)).toMatchObject({ press: { key: "shortcut", keys: "delete" } });
    // Ctrl alone makes one too (the review's `ctrl+shift+s`), in a text field and out of one.
    expect(browserCall("press", { keys: "ctrl+shift+s", ref: "e1" }, known, known)).toMatchObject({
      press: { key: "shortcut", keys: "ctrl+shift+s", control: { role: "textbox" } },
    });
    expect(browserCall("press", { keys: "ctrl+s" }, known, known)).toMatchObject({ press: { key: "shortcut", keys: "ctrl+s", control: { role: "link" } } });
    // With nothing focused and no ref the focus is unknown, which counts as no text field: a bare `l` is judged, with no control.
    const unfocused = [{ ref: "e1", role: "textbox", name: "Message" }];
    expect(browserCall("press", { keys: "l" }, unfocused, unfocused)).toEqual({
      ok: true,
      op: "press",
      args: { keys: "l" },
      press: { key: "shortcut", keys: "l" },
    });
    expect(browserCall("press", { keys: "backspace" }, unfocused, unfocused)).toMatchObject({ press: { key: "shortcut", keys: "backspace" } });
    expect(browserCall("press", { keys: "a", ref: "e1" }, known, known)).not.toHaveProperty("press");
    expect(browserCall("press", { keys: "backspace", ref: "e1" }, known, known)).not.toHaveProperty("press");
    expect(browserCall("press", { keys: "down" }, known, known)).not.toHaveProperty("press");
    expect(browserCall("press", { keys: "tab" }, known, known)).not.toHaveProperty("press");
  });
});

describe("reading a checkout", () => {
  const read = { checkout: "AAECAwQFBgcICQoLDA0ODw", top: "https://shop.example.com", amount: 2499, currency: "USD", card: "site" };
  const field = { ...read, card: "field", field: "e41", role: "textbox", name: "Card number" };

  test("its own ops come with minor 6, which a box of this module's minor lists: see then change, neither a page op", () => {
    expect(CHECKOUT_MINOR).toBeLessThanOrEqual(BOX_MINOR);
    expect(boxOps).toEqual(expect.arrayContaining(["checkout_read", "checkout_submit"]));
    expect(classifyBoxOp("checkout_read")).toEqual({ class: "see", own: true, budgetMs: 10_000 });
    expect(classifyBoxOp("checkout_submit")).toEqual({ class: "change", own: true, budgetMs: 15_000 });
    expect(pageActingOps.has("checkout_submit")).toBe(false);
    expect(boxCommandCode("checkout_read", "refused", "unsafe_frame")).toBe("internal_error");
    expect(boxCommandCode("checkout_submit", "refused", "obscured")).toBe("page_changed");
  });

  test("a read is a pending checkout with the site's card, one with a card field, or why it isn't certain", () => {
    expect(readBoxCheckout(JSON.stringify(read))).toEqual({ kind: "certain", ...read, card: { kind: "site" } });
    expect(readBoxCheckout(JSON.stringify(field))).toEqual({
      kind: "certain",
      ...read,
      card: { kind: "field", ref: "e41", role: "textbox", name: "Card number" },
    });
    const { name: _, ...unnamed } = field;
    expect(readBoxCheckout(JSON.stringify(unnamed))).toMatchObject({ card: { kind: "field", ref: "e41", role: "textbox" } });
    for (const why of ["unknown_currency", "no_total", "totals_differ"]) {
      expect(readBoxCheckout(JSON.stringify({ top: read.top, uncertain: why }))).toEqual({ kind: "uncertain", top: read.top, why });
    }
  });

  test("a read of a charge phrase says so, and nothing else does", () => {
    expect(readBoxCheckout(JSON.stringify({ ...read, from: "charge" }))).toEqual({ kind: "certain", ...read, card: { kind: "site" }, from: "charge" });
    expect(readBoxCheckout(JSON.stringify({ ...field, from: "charge" }))).toMatchObject({ from: "charge", card: { kind: "field", ref: "e41" } });
    expect(readBoxCheckout(JSON.stringify(read))).not.toHaveProperty("from");
    for (const from of ["label", "", 1, null]) {
      expect(readBoxCheckout(JSON.stringify({ ...read, from })), String(from)).toBeUndefined();
    }
    expect(readBoxCheckout(JSON.stringify({ ...read, from: "charge", extra: 1 }))).toBeUndefined();
    expect(readBoxCheckout(JSON.stringify({ top: read.top, uncertain: "no_total", from: "charge" }))).toBeUndefined();
  });

  test("a read that stands beside a charge label that does not agree says so", () => {
    expect(readBoxCheckout(JSON.stringify({ ...read, unsure: "charge" }))).toEqual({ kind: "certain", ...read, card: { kind: "site" }, unsure: "charge" });
    expect(readBoxCheckout(JSON.stringify({ ...field, unsure: "charge" }))).toMatchObject({ unsure: "charge", card: { kind: "field", ref: "e41" } });
    for (const unsure of ["label", "", 1, null, true]) {
      expect(readBoxCheckout(JSON.stringify({ ...read, unsure })), String(unsure)).toBeUndefined();
    }
    expect(readBoxCheckout(JSON.stringify({ ...read, unsure: "charge", from: "charge" }))).toBeUndefined();
    expect(readBoxCheckout(JSON.stringify({ ...read, unsure: "charge", extra: 1 }))).toBeUndefined();
    expect(readBoxCheckout(JSON.stringify({ top: read.top, uncertain: "no_amount" }))).toBeUndefined();
    expect(readBoxCheckout(JSON.stringify({ top: read.top, uncertain: "no_money" }))).toBeUndefined();
  });

  test("anything else is no read", () => {
    for (const changed of [
      { ...read, extra: 1 },
      { ...read, amount: 0 },
      { ...read, amount: 24.99 },
      { ...read, currency: "usd" },
      { ...read, top: "https://192.0.2.1" },
      { ...read, checkout: "short" },
      { ...read, card: "vault" },
      { ...read, field: "e41" },
      { ...field, role: "button" },
      { ...field, field: "41" },
      { top: read.top, uncertain: "maybe" },
      { top: read.top, uncertain: "no_total", amount: 2499 },
    ]) {
      expect(readBoxCheckout(JSON.stringify(changed)), JSON.stringify(changed)).toBeUndefined();
    }
    expect(readBoxCheckout("[]")).toBeUndefined();
  });

  test("a press reads as the checkout it pressed for", () => {
    const pressed = { checkout: read.checkout, pressed: true };
    expect(readBoxPressed(JSON.stringify(pressed))).toBe(read.checkout);
    expect(readBoxPressed(JSON.stringify({ ...pressed, pressed: false }))).toBeUndefined();
    expect(readBoxPressed(JSON.stringify({ checkout: read.checkout }))).toBeUndefined();
  });
});

describe("windows", () => {
  const Windowed = [
    "open",
    "observe",
    "click",
    "type",
    "select",
    "press",
    "scroll",
    "back",
    "hover",
    "forward",
    "reload",
    "look_part",
    "tabs_list",
    "tabs_switch",
    "tabs_new",
    "tabs_close",
    "wait",
    "pay_offer",
    "fill_offer",
    "open_signin_link",
    "checkout_read",
    "view_open",
    "downloads",
    "upload",
    "keep",
    "extract",
    "window_thumb",
    "window_still",
    "click_at",
    "drag",
    "look",
  ];

  test("windows come with minor 7, which a box of this module's minor lists: two change ops, neither own nor a page op", () => {
    expect(WINDOW_MINOR).toBe(7);
    expect(BOX_MINOR).toBeGreaterThanOrEqual(WINDOW_MINOR);
    expect(boxOps).toEqual(expect.arrayContaining(["window_new", "window_close"]));
    expect(classifyBoxOp("window_new")).toEqual({ class: "change", own: false, budgetMs: 30_000 });
    expect(classifyBoxOp("window_close")).toEqual({ class: "change", own: false, budgetMs: 10_000 });
    expect(pageActingOps.has("window_new")).toBe(false);
    expect(windowOps).toEqual(new Set(["window_new", "window_close"]));
  });

  test("the person's own Chrome gets the views' line from minor 27, later than the cloud box's 20, and no minor is spoken that the box does not", () => {
    expect(BOX_VIEW_LINE_MINOR).toBe(20);
    expect(BOX_CHROME_VIEW_LINE_MINOR).toBe(27);
    expect(BOX_CHROME_VIEW_LINE_MINOR).toBeGreaterThan(BOX_VIEW_LINE_MINOR);
    expect(BOX_MINOR).toBeGreaterThanOrEqual(BOX_CHROME_VIEW_LINE_MINOR);
  });

  test("the task's line is one line for each window from minor 28: page ops by their window, a window opening in a line of its own, and every other op alone", () => {
    expect(BOX_WINDOW_LINES_MINOR).toBe(28);
    expect(BOX_MINOR).toBeGreaterThanOrEqual(BOX_WINDOW_LINES_MINOR);
    expect(boxWindowLine("wait", { window: "w2", seconds: 30 })).toBe("window:w2");
    expect(boxWindowLine("click", { window: "w3", ref: "e1" })).toBe("window:w3");
    expect(boxWindowLine("observe", {})).toBe("window:w1");
    expect(boxWindowLine("tabs_close", { window: "w2", tab: "t4" })).toBe("window:w2");
    expect(boxWindowLine("window_close", { window: "w2" })).toBe("window:w2");
    expect(boxWindowLine("window_new", {})).toBe("window:new");
    for (const op of [
      "health",
      "fill",
      "fill_offer",
      "fill_end",
      "upload",
      "logins_load",
      "pay_start",
      "checkout_submit",
      "downloads",
      "view_open",
      "window_thumb",
      "home_status",
      "computer_run",
    ]) {
      expect(boxWindowLine(op, { window: "w2" }), op).toBeUndefined();
    }
    // every op that acts in a page is in a window's line
    for (const op of pageActingOps) {
      expect(boxWindowLine(op, { window: "w2" }), op).toBe("window:w2");
    }
  });

  test("a run's answer names what the box received from minor 34, and a run brought content in unless the box said it received next to nothing", () => {
    expect(COMPUTER_RECEIVED_MINOR).toBe(34);
    expect(BOX_MINOR).toBeGreaterThanOrEqual(COMPUTER_RECEIVED_MINOR);
    const five = { exit: 0, ms: 12, stopped: false, size: 5, parts: 1 };
    expect(readBoxComputerRun(JSON.stringify(five))).toEqual(five);
    expect(readBoxComputerRun(JSON.stringify({ ...five, received: 0 }))).toEqual({ ...five, received: 0 });
    expect(readBoxComputerRun(JSON.stringify({ ...five, received: 4096 }))?.received).toBe(4096);
    // The box could not count: no number, which reads as unknown.
    expect(readBoxComputerRun(JSON.stringify({ ...five, received: null }))).toEqual(five);
    for (const bad of [-1, 1.5, "4096", true, {}, []]) {
      expect(readBoxComputerRun(JSON.stringify({ ...five, received: bad })), JSON.stringify(bad)).toBeUndefined();
    }
    expect(readBoxComputerRun(JSON.stringify({ ...five, other: 1 }))).toBeUndefined();
    expect(readBoxComputerRun(JSON.stringify({ ...five, received: 0, other: 1 }))).toBeUndefined();
    expect(runReadOutside({})).toBe(true);
    expect(runReadOutside({ received: 0 })).toBe(false);
    expect(runReadOutside({ received: COMPUTER_QUIET_BYTES })).toBe(false);
    expect(runReadOutside({ received: COMPUTER_QUIET_BYTES + 1 })).toBe(true);
  });

  test("a run takes the members of a jail from minor 35: offline, one folder, and folders hidden, each held to its pattern", () => {
    expect(COMPUTER_JAIL_MINOR).toBe(35);
    expect(BOX_MINOR).toBeGreaterThanOrEqual(COMPUTER_JAIL_MINOR);
    const run = { language: "shell", seconds: 10, part: 1, parts: 1, size: 4, data: "ZWNobw" };
    const ok = { ok: true };
    expect(checkBoxArgs("computer_run", run, COMPUTER_JAIL_MINOR)).toEqual(ok);
    expect(checkBoxArgs("computer_run", { ...run, offline: "yes" }, COMPUTER_JAIL_MINOR)).toEqual(ok);
    expect(checkBoxArgs("computer_run", { ...run, offline: "yes", folder: "tidepool", background: "yes" }, COMPUTER_JAIL_MINOR)).toEqual(ok);
    expect(checkBoxArgs("computer_run", { ...run, folder: "My.app_2-b" }, COMPUTER_JAIL_MINOR)).toEqual(ok);
    expect(checkBoxArgs("computer_run", { ...run, hidden: "a/b.c/d-e" }, COMPUTER_JAIL_MINOR)).toEqual(ok);
    // A box of an older minor lists none of them, so a call that names one is not one it supports, and no jail is ever dropped on the way.
    for (const members of [{ offline: "yes" }, { folder: "tidepool" }, { hidden: "a/b" }]) {
      expect(checkBoxArgs("computer_run", { ...run, ...members }, COMPUTER_JAIL_MINOR - 1).ok, JSON.stringify(members)).toBe(false);
    }
    for (const bad of [
      { offline: "no" },
      { offline: true },
      { folder: "" },
      { folder: ".." },
      { folder: "." },
      { folder: "a/b" },
      { folder: "a b" },
      { folder: "x".repeat(81) },
      { hidden: "" },
      { hidden: ".." },
      { hidden: "a/../b" },
      { hidden: "a//b" },
      { hidden: "a/" },
      { hidden: "/a" },
      { hidden: Array.from({ length: MAX_COMPUTER_HIDDEN + 1 }, (_, each) => `f${each}`).join("/") },
    ]) {
      expect(checkBoxArgs("computer_run", { ...run, ...bad }, COMPUTER_JAIL_MINOR).ok, JSON.stringify(bad)).toBe(false);
    }
    expect(
      checkBoxArgs("computer_run", { ...run, hidden: Array.from({ length: MAX_COMPUTER_HIDDEN }, (_, each) => `f${each}`).join("/") }, COMPUTER_JAIL_MINOR),
    ).toEqual(ok);
    expect(COMPUTER_FOLDER_NAME.test("tidepool")).toBe(true);
    expect(COMPUTER_HIDDEN_LIST.test("tidepool/budgetkit")).toBe(true);
  });

  test("a view is of its window's own tab from minor 36: screencast with or without a window, and never on an older box (change window-views)", () => {
    expect(WINDOW_VIEWS_MINOR).toBe(36);
    expect(BOX_MINOR).toBeGreaterThanOrEqual(WINDOW_VIEWS_MINOR);
    const ok = { ok: true };
    expect(checkBoxArgs("view_open", { view: "v1", window: "w2", screencast: true }, WINDOW_VIEWS_MINOR)).toEqual(ok);
    expect(checkBoxArgs("view_open", { view: "v1", window: "w2" }, WINDOW_VIEWS_MINOR)).toEqual(ok);
    expect(checkBoxArgs("view_open", { view: "v1", screencast: true }, WINDOW_VIEWS_MINOR)).toEqual(ok);
    expect(checkBoxArgs("view_open", { view: "v1", window: "w2", screencast: "yes" }, WINDOW_VIEWS_MINOR).ok).toBe(false);
    expect(checkBoxArgs("view_open", { view: "v1", window: "w2", screencast: true }, WINDOW_VIEWS_MINOR - 1).ok).toBe(false);
  });

  test("a restore's failures of the box's own have codes of their own from minor 30, and a backed-up header is no longer than a backup's longest", () => {
    expect(HOME_KEEP_MINOR).toBe(30);
    expect(BOX_MINOR).toBeGreaterThanOrEqual(HOME_KEEP_MINOR);
    for (const code of ["disk", "killed", "swap", "archive", "refused", "store", "stopped", "too_large"]) {
      expect(readBoxHomeStatus(JSON.stringify({ state: "failed", op: "restore", code, signins: 0 })), code).toEqual({
        state: "failed",
        op: "restore",
        code,
        signins: 0,
      });
    }
    expect(readBoxHomeStatus(JSON.stringify({ state: "failed", op: "restore", code: "full", signins: 0 }))).toBeUndefined();
    const backup = encodeBase64url(new Uint8Array(16).fill(1));
    const backedUp = (header: number): string => JSON.stringify({ state: "backed_up", backup, size: 1 << 30, header, signins: 0 });
    expect(readBoxHomeStatus(backedUp(MAX_HOME_HEADER_BYTES))).toMatchObject({ state: "backed_up", header: MAX_HOME_HEADER_BYTES });
    expect(readBoxHomeStatus(backedUp(MAX_HOME_HEADER_BYTES + 1))).toBeUndefined();
  });

  test("grant comes with minor 25: the web grant a browser's offer was signed under, on view_open alone, refused below that minor and when malformed", () => {
    expect(VIEW_GRANT_MINOR).toBe(25);
    expect(BOX_MINOR).toBeGreaterThanOrEqual(VIEW_GRANT_MINOR);
    const grant = encodeBase64url(new Uint8Array(700).fill(7));
    for (const op of definedBoxOps) {
      expect(fitsBoxArg(op, "grant", grant), op).toBe(op === "view_open");
    }
    const args = { view: "aaaaaaaaaaaaaaaaaaaaaa", run: "bbbbbbbbbbbbbbbbbbbbbb", grant };
    expect(checkBoxArgs("view_open", args, VIEW_GRANT_MINOR)).toEqual({ ok: true });
    expect(checkBoxArgs("view_open", args)).toEqual({ ok: true });
    // An extension of the minor before it lists no such member, and a view without one is as it ever was.
    expect(checkBoxArgs("view_open", args, VIEW_GRANT_MINOR - 1)).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("view_open", { view: args.view, run: args.run }, VIEW_GRANT_MINOR - 1)).toEqual({ ok: true });
    for (const bad of ["", "not base64url!", encodeBase64url(new Uint8Array(3000)), 1, null, true]) {
      expect(fitsBoxArg("view_open", "grant", bad), String(bad)).toBe(false);
    }
  });

  test("shape is the phone's picture as \"WxH\" in points, on view_open alone: it has no minor of its own and is bounded like the sealed channel's shape", () => {
    const args = { view: "aaaaaaaaaaaaaaaaaaaaaa", run: "bbbbbbbbbbbbbbbbbbbbbb", shape: "390x780" };
    for (const op of definedBoxOps) {
      expect(fitsBoxArg(op, "shape", "390x780"), op).toBe(op === "view_open");
    }
    // sent only to an extension that said it resumes (rule 187), so no minor gates it, and the box's hello is as it was
    expect(checkBoxArgs("view_open", args)).toEqual({ ok: true });
    expect(checkBoxArgs("view_open", args, BOX_MINOR)).toEqual({ ok: true });
    expect(checkBoxArgs("view_open", args, WINDOW_MINOR)).toEqual({ ok: true });
    expect(checkBoxArgs("view_open", { view: args.view, shape: "100x8192", window: "w2" }, BOX_MINOR)).toEqual({ ok: true });
    for (const bad of [
      "",
      "390",
      "390x",
      "x780",
      "390x780x1",
      "99x780",
      "390x99",
      "8193x780",
      "390x8193",
      "0390x780",
      "390.5x780",
      "-390x780",
      " 390x780",
      "390x780 ",
      "390X780",
      390,
      null,
      true,
      { width: 390, height: 780 },
    ]) {
      expect(fitsBoxArg("view_open", "shape", bad), String(bad)).toBe(false);
    }
  });

  test("frames comes with minor 24: the top frame alone, on the ops that answer with an observation and no other, refused below that minor", () => {
    expect(FRAMES_MINOR).toBe(24);
    expect(BOX_MINOR).toBeGreaterThanOrEqual(FRAMES_MINOR);
    expect(observingOps).toEqual(
      new Set([
        "open",
        "observe",
        "click",
        "hover",
        "click_at",
        "drag",
        "type",
        "select",
        "press",
        "scroll",
        "back",
        "forward",
        "reload",
        "tabs_switch",
        "tabs_new",
        "tabs_close",
        "wait",
      ]),
    );
    for (const op of definedBoxOps) {
      expect(fitsBoxArg(op, "frames", "top"), op).toBe(observingOps.has(op));
    }
    for (const frames of ["all", "Top", "", 1, true, null, ["top"]]) {
      expect(fitsBoxArg("observe", "frames", frames), String(frames)).toBe(false);
    }
    expect(checkBoxArgs("observe", { frames: "top" }, FRAMES_MINOR)).toEqual({ ok: true });
    expect(checkBoxArgs("observe", { frames: "top" })).toEqual({ ok: true });
    // A box of the minor before it lists no such member.
    expect(checkBoxArgs("observe", { frames: "top" }, FRAMES_MINOR - 1)).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("click", { ref: "e1", role: "link", frames: "top" }, FRAMES_MINOR - 1)).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("click", { ref: "e1", role: "link", frames: "top", window: "w2" }, FRAMES_MINOR)).toEqual({ ok: true });
    expect(checkBoxArgs("tabs_list", { frames: "top" }, FRAMES_MINOR)).toEqual({ ok: false, code: "invalid_args" });
  });

  test("a window is w1 to w999, written without a leading zero, and fits the ops that take one", () => {
    for (const window of ["w1", "w2", "w10", "w999"]) {
      expect(fitsBoxArg("tabs_list", "window", window), window).toBe(true);
    }
    for (const window of ["w0", "w01", "w1000", "W1", "t1", "w", "w-1", "w1 ", "", 1, null, true]) {
      expect(fitsBoxArg("tabs_list", "window", window), String(window)).toBe(false);
    }
  });

  test("every op of the contract takes an optional window, and no other op does", () => {
    for (const op of definedBoxOps) {
      expect(fitsBoxArg(op, "window", "w1"), op).toBe(Windowed.includes(op) || op === "window_close");
    }
    expect(checkBoxArgs("observe", { window: "w2" })).toEqual({ ok: true });
    expect(checkBoxArgs("tabs_switch", { tab: "t3", window: "w2" })).toEqual({ ok: true });
    expect(checkBoxArgs("open", { url: "https://www.example.com/", window: "w2", new: true })).toEqual({ ok: true });
    expect(checkBoxArgs("window_new", {})).toEqual({ ok: true });
    expect(checkBoxArgs("window_new", { url: "https://www.example.com/" })).toEqual({ ok: true });
    expect(checkBoxArgs("window_new", { window: "w1" })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("window_close", {})).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("window_close", { window: "w2" })).toEqual({ ok: true });
    // The fill and the payment follow the tab their offer named.
    expect(checkBoxArgs("fill", { fill: "f1", sealed: "AAAA", window: "w1" })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("checkout_submit", { window: "w1" })).toEqual({ ok: false, code: "invalid_args" });
  });

  test("a connection below minor 7 gets unsupported for the new ops and invalid_args for the argument, as an unknown member", () => {
    expect(checkBoxArgs("window_new", {}, 6)).toEqual({ ok: false, code: "unsupported" });
    expect(checkBoxArgs("window_close", { window: "w1" }, 6)).toEqual({ ok: false, code: "unsupported" });
    expect(checkBoxArgs("observe", { window: "w1" }, 6)).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("observe", {}, 6)).toEqual({ ok: true });
    expect(checkBoxArgs("observe", { window: "w1" }, 7)).toEqual({ ok: true });
    expect(checkBoxArgs("window_new", {}, 7)).toEqual({ ok: true });
  });

  test("a still's result reads as exactly the members rule 157 gives, and the picture is held to the limits", () => {
    // A JPEG of 128 by 90 pixels, padded to a length: its start, a frame header, filler and its end.
    const picture = (length: number, w = 128, h = 90): Uint8Array => {
      const head = [0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      return Uint8Array.from([...head, ...new Array<number>(length - head.length - 2).fill(7), 0xff, 0xd9]);
    };
    const data = encodeBase64url(picture(40));
    const result = { window: "w2", tab: "t5", w: 128, h: 90, type: "jpeg", data };
    expect(readBoxWindowThumb(JSON.stringify(result))).toEqual({ window: "w2", tab: "t5", w: 128, h: 90, data: picture(40) });
    for (const bad of [
      { type: "png" },
      { w: 0 },
      { w: 257 },
      { h: 1025 },
      { window: "w0" },
      { tab: "x" },
      { data: "not base64url!" },
      { data: encodeBase64url(picture(BOX_MAX_THUMB_BYTES + 1)) },
      // Not a picture of the size said: another size, no end marker, bytes that are not a JPEG at all.
      { w: 129 },
      { data: encodeBase64url(picture(40).slice(0, 39)) },
      { data: encodeBase64url(new TextEncoder().encode("<svg onload=x/>")) },
    ]) {
      expect(readBoxWindowThumb(JSON.stringify({ ...result, ...bad })), JSON.stringify(bad).slice(0, 30)).toBeUndefined();
    }
    expect(readBoxWindowThumb(JSON.stringify({ ...result, extra: 1 }))).toBeUndefined();
    expect(readBoxWindowThumb(JSON.stringify({ window: "w2", tab: "t5", w: 128, h: 90, type: "jpeg" }))).toBeUndefined();
    expect(readBoxWindowThumb(encodeBase64url(picture(BOX_MAX_THUMB_BYTES + 1)))).toBeUndefined();
    expect(readBoxWindowThumb(JSON.stringify({ ...result, data: encodeBase64url(picture(BOX_MAX_THUMB_BYTES)) }))).toMatchObject({ window: "w2" });
  });

  test("a result reads as exactly the members rule 123 gives", () => {
    expect(readBoxWindowOpened('{"window":"w2","tab":"t5"}')).toEqual({ window: "w2", tab: "t5" });
    expect(readBoxWindowOpened('{"window":"w2","tab":"t5","x":1}')).toBeUndefined();
    expect(readBoxWindowOpened('{"window":"w0","tab":"t5"}')).toBeUndefined();
    expect(readBoxWindowOpened('{"window":"w2"}')).toBeUndefined();
    expect(readBoxWindowClosed('{"window":"w2","closed":true}')).toBe("w2");
    expect(readBoxWindowClosed('{"window":"w2","closed":false}')).toBeUndefined();
    expect(readBoxWindowClosed('{"window":"2","closed":true}')).toBeUndefined();
  });

  test("their codes become command codes as any other call's", () => {
    expect(boxCommandCode("window_close", "refused", "not_found")).toBe("not_found");
    expect(boxCommandCode("window_close", "refused", "busy")).toBe("internal_error");
    expect(boxCommandCode("window_new", "failed", "load_failed")).toBe("unavailable");
    expect(boxCommandCode("window_new", "lost")).toBe("interrupted");
  });
});

describe("a relay address's parts (rule 48)", () => {
  test("names TLS, the host, the port and the transport the address says", () => {
    expect(relayAddress("turns:turn.example.com:443?transport=tcp")).toEqual({ tls: true, host: "turn.example.com", port: 443, transport: "tcp" });
    expect(relayAddress("turn:turn.example.com")).toEqual({ tls: false, host: "turn.example.com", port: undefined, transport: undefined });
    // biome-ignore lint/security/noSecrets: a made-up relay address, whose characters read as entropy.
    expect(relayAddress("turn:10.0.0.2:3478?transport=udp")).toEqual({ tls: false, host: "10.0.0.2", port: 3478, transport: "udp" });
  });

  test("takes nothing relay_set's urls refuse", () => {
    for (const refused of [
      "turns:[::1]:443",
      "turns:host_name:443",
      "turns:host:0",
      "turns:host:70000",
      "stun:host:3478",
      "turns:host?transport=tls",
      `turns:${"a".repeat(255)}`,
    ]) {
      expect(relayAddress(refused), refused).toBeUndefined();
    }
  });
});

describe("the point an `obscured` refusal names (rule 38)", () => {
  test("is the node's middle as `at_<x>_<y>`, rounded, and reads back to the same point", () => {
    expect(coverDetail(640.4, 388.6)).toBe("at_640_389");
    expect(coverPoint("at_640_389")).toEqual({ x: 640, y: 389 });
    expect(coverPoint(coverDetail(0, 20_000))).toEqual({ x: 0, y: 20_000 });
  });

  test("is none for a point `click_at` does not take, and no other detail names a point", () => {
    for (const [x, y] of [
      [-1, 5],
      [5, -0.6],
      [20_001, 5],
      [5, 20_001],
      [Number.NaN, 1],
      [1, Number.POSITIVE_INFINITY],
    ] as const) {
      expect(coverDetail(x, y), `${x},${y}`).toBeUndefined();
    }
    for (const detail of [
      undefined,
      "",
      "at_",
      "at_1",
      "at_1_",
      "at__2",
      "at_1_2_3",
      "at_-1_2",
      "at_70000_1",
      "at_1_20001",
      "guard_closed",
      "AT_1_2",
      "at_1_2 ",
    ]) {
      expect(coverPoint(detail), String(detail)).toBeUndefined();
    }
  });
});
