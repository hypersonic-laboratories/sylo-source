// Rule 40 of the people spec, held in the source: whether a sender is blocked or admitted is read where the envelope's bytes are stored and the item is
// charged to the receiver's shared totals, and by nothing that answers the sender or keeps its counts. A check of what the code says, beside
// ./peers-indistinct.test.ts, which checks what it does. Whoever makes one of these fail has made a sender's answer, or how long something of it is kept,
// depend on a block: the fix is in the code, never in this list.
import { describe, expect, it } from "vitest";
import store from "./peer-store.ts?raw";
import desk from "./peers.ts?raw";

/** Source with its comments taken out: what the code reads, not what it says about itself. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/^\s*\/\/.*$/gmu, "");
}

/** The text of a top-level function or interface of ./peer-store.ts, from its declaration to the closing brace at the margin. */
function declared(source: string, head: string): string {
  const start = source.indexOf(head);
  const end = source.indexOf("\n}\n", start);
  if (start === -1 || end === -1) {
    throw new Error(`no ${head}`);
  }
  return source.slice(start, end);
}

/** The text of one method of the desk, from its name to the closing brace at a method's indent. */
function method(source: string, name: string): string {
  // A method's name is letters after an optional `#`, neither of which a pattern reads as anything but itself.
  const start = source.search(new RegExp(`\\n  (?:async )?${name}\\(`, "u"));
  const end = source.indexOf("\n  }\n", Math.max(start, 0));
  if (start === -1 || end === -1) {
    throw new Error(`no method ${name}`);
  }
  return source.slice(start, end);
}

/** Every method of the desk by name, with its body (the text after the line that declares it), so that a statement can be traced to the one it stands in. */
function methods(source: string): Map<string, string> {
  const start = source.indexOf("export class PeersDesk {");
  const body = source.slice(start, source.indexOf("\n}\n", start) + 1);
  const found = new Map<string, string>();
  for (const match of body.matchAll(/\n {2}(?:async )?(#?[A-Za-z]+)\(/gu)) {
    const name = match[1] ?? "";
    if (!found.has(name)) {
      const text = method(body, name);
      found.set(name, text.slice(text.indexOf("\n", 1)));
    }
  }
  return found;
}

const STORE = code(store);
const DESK = code(desk);
/** How the flag, or either list it is made of, is named anywhere in the two files. */
const FLAG = /hidden|blocked|admitted|peer_lists|testPeers|#listed|#admitted|#hidden|applyFlag/u;

describe("the flag of rule 40", () => {
  it("is no part of what a sender's decision is given, and is named nowhere in the decision", () => {
    for (const name of ["export interface SenderState", "export interface OthersTotals", "export interface SenderView"]) {
      expect(declared(STORE, name), name).not.toMatch(FLAG);
    }
    const decision = declared(STORE, "export function senderDecision(");
    expect(decision).not.toMatch(FLAG);
    // It takes the view that has no flag, not the one that has.
    expect(decision).toMatch(/^export function senderDecision\(view: SenderView,/u);
    expect(declared(STORE, "export interface StoreView extends SenderView")).toMatch(/readonly hidden: boolean;/u);
  });

  it("is applied by one function, which changes whether the bytes are stored and whether the item is charged, and nothing else", () => {
    const apply = declared(STORE, "export function applyFlag(");
    expect(apply).toMatch(/return \{ \.\.\.decision, keep: real, charge: real \};/u);
    // The only reader of `hidden` in the file, with the function that hands it over.
    const readers = STORE.split("\nexport ")
      .filter((part) => /\bhidden\b/u.test(part))
      .map((part) =>
        part
          .split(/[^A-Za-z ]/u, 1)
          .join("")
          .trim(),
      );
    expect(readers).toEqual(["interface StoreView extends SenderView", "function applyFlag", "function peerStore"]);
  });

  it("is read at two places of the desk: where an item is stored, and where one that opened is handled", () => {
    const all = methods(DESK);
    const naming = (pattern: RegExp): string[] => [...all].filter(([name, text]) => name !== "#hidden" && pattern.test(text)).map(([name]) => name);
    expect(naming(/#hidden\(/u)).toEqual(["#store", "#handle"]);
    expect(naming(/applyFlag\(/u)).toEqual(["#store"]);
    // The two lists the flag is made of are read for it by `#hidden` alone; `#setListed` reads the blocked list to change it.
    // Both halves are read every time, whichever way the first stands.
    expect(method(DESK, "#hidden")).toMatch(
      /const blocked = this\.#listed\("blocked", account\);\s*const admitted = this\.#admitted\(account\);\s*return blocked \|\| !admitted;/u,
    );
    expect(naming(/#admitted\(/u)).toEqual([]);
    // Admission is the test pairs and, from 1.6, a contact neither moved nor changed (rule 38): what it reads, and nothing else, and only for `#hidden`.
    expect(method(DESK, "#admitted")).toMatch(
      /const paired = this\.#self\(\)\?\.testPeers\.includes\(encodeBase64url\(account\)\) === true;\s*const contact = this\.#contactState\(account\);\s*return paired \|\| contact === "ok" \|\| contact === "ahead";/u,
    );
    // Of a contact, admission reads its state alone, by a helper nothing else calls.
    expect(method(DESK, "#contactState").match(/SELECT [^"]*/gu)).toEqual(["SELECT state FROM peer_contacts WHERE account = ?"]);
    expect(naming(/#contactState\(/u)).toEqual(["#admitted"]);
    // And rule 43's openable, which the pass reads, is the same two states.
    expect(method(DESK, "#openable")).toMatch(/return contact !== undefined && \(contact\.state === "ok" \|\| contact\.state === "ahead"\);/u);
    expect(method(DESK, "#admitted")).not.toMatch(/blocked|peer_lists|peer_seen|peer_senders|peer_items|state IN|#listed/u);
    // `#setListed` reads the person's own list for its bound from the table, not through `#listed`, which holds the relay's blocks too at home.
    expect(naming(/#listed\("blocked"/u)).toEqual([]);
    // In `#store` the decision is made first, from a view that was built with no flag, and the flag is applied to it after.
    const storing = method(DESK, "#store");
    const decided = storing.indexOf("senderDecision(this.#senderView(");
    expect(decided).toBeGreaterThan(-1);
    expect(storing.indexOf("applyFlag(decision, this.#hidden(")).toBeGreaterThan(decided);
  });

  it("is named by nothing that reads, counts, frees or lets go what is kept of a sender", () => {
    // Everything on a sender's own path: what its answer is read from, its row, the sweep, the pass and what the pass frees with.
    for (const name of [
      "#senderView",
      "#sender",
      "#keepSender",
      "#keepTaken",
      "#totals",
      "#sweep",
      "#pass",
      "#reachIds",
      "#checkable",
      "#unreached",
      "#openStored",
      "#storedItem",
      "#drop",
      "#uncount",
      "#keepItem",
      "#open",
    ]) {
      expect(method(DESK, name), name).not.toMatch(FLAG);
    }
    // What a sender is shown it holds is a count of its ids not past their `exp`: no column a pass writes is read for it, nor for the others' held total.
    const view = method(DESK, "#senderView");
    expect(view).not.toMatch(/\bheld\b\s*=|\bkept\b\s*=|SUM\((?!size\))|peer_items/u);
    expect(view).toMatch(/SELECT COUNT\(\*\) AS n, COALESCE\(SUM\(size\), 0\) AS bytes FROM peer_seen WHERE sender = \? AND exp > \?/u);
    expect(view).toMatch(/SELECT COUNT\(\*\) AS n, COALESCE\(SUM\(size\), 0\) AS bytes FROM peer_seen WHERE charged = 1 AND sender != \? AND exp > \?/u);
    // `put` reads the Sylo's own account, which carries the lists, and never looks into them.
    expect(method(DESK, "put")).not.toMatch(/blocked|admitted|testPeers|#listed|#hidden/u);
    // Nor, from 1.6, into the contacts list, which admission now reads: a sender's answer and its counts rest on no contact's row or state.
    for (const name of ["put", "#store", "#senderView", "#sender", "#keepSender", "#keepTaken", "#totals", "#sweep"]) {
      expect(method(DESK, name), name).not.toMatch(/peer_contacts|#contact\(|#openable\(/u);
    }
  });

  it("asks for an alert by what the decision leaves alone: told after every id taken alike, and read for no sender's answer", () => {
    expect(method(DESK, "put")).toMatch(/if \(outcome\.taken !== undefined\) \{[^}]*this\.#host\.alert\(outcome\.alerts\);\s*\}\s*return outcome\.answer;/u);
    const storing = method(DESK, "#store");
    expect(storing.indexOf('#listed("muted"')).toBeGreaterThan(storing.indexOf("applyFlag("));
    expect(method(DESK, "#senderView")).not.toMatch(/\btaken\b|alert/iu);
  });

  it("leaves a sender's row to the one writer, a call that counted: a block writes only what was charged, and an unblock nothing", () => {
    const all = methods(DESK);
    const writers = (table: string): string[] =>
      [...all].filter(([, text]) => new RegExp(`(?:INSERT[A-Z ]* INTO|UPDATE|DELETE FROM) ${table}\\b`, "u").test(text)).map(([name]) => name);
    expect(writers("peer_senders")).toEqual(["#block", "#keepSender", "#sweep"]);
    // A relay reaches ids by `#reachHome`, as a pass does by `#reachIds` (the home spec, rule 77).
    expect(writers("peer_seen")).toEqual(["#block", "#sweep", "#keepTaken", "#reachIds", "#reachHome"]);
    // No statement lowers what a sender is shown it holds: `held` is written once, at the take, and an id counts until its `exp` (from a review of 1.6).
    expect(DESK).not.toMatch(/SET [^"]*\bheld\b/u);
    const block = method(DESK, "#block");
    // Of the sender's row, `#block` writes the one column that is the receiver's; of its ids, the one word that says what was charged.
    expect(block.match(/UPDATE peer_senders SET [^"]*/gu)).toEqual(["UPDATE peer_senders SET charged = 0 WHERE account = ?"]);
    expect(block.match(/UPDATE peer_seen SET [^"]*/gu)).toEqual(["UPDATE peer_seen SET charged = 0 WHERE sender = ? AND charged = 1"]);
    expect(block).not.toMatch(/heard|#keepSender|DELETE FROM peer_seen|DELETE FROM peer_senders/u);
    // An unblock, and a mute, touch the lists and nothing of any sender.
    expect(method(DESK, "#setListed")).not.toMatch(/peer_seen|peer_senders|peer_items|#keepSender/u);
    // And nothing lets an id go before its `exp`: the one statement that deletes ids is the sweep's, by `exp` alone.
    expect(DESK.match(/DELETE FROM peer_seen[^"]*/gu)).toEqual(["DELETE FROM peer_seen WHERE exp <= ?"]);
    expect(DESK).not.toMatch(/MAX_SHADOW_IDS|#capShadows|\btail\b/u);
  });

  it("decides what counts as held, what a pass reaches and whether a pass is due from what is kept of a sender and the key state, never from what was stored", () => {
    const all = methods(DESK);
    const naming = (pattern: RegExp): string[] => [...all].filter(([, text]) => pattern.test(text)).map(([name]) => name);
    // Every statement that reads the stored envelopes, by the method it stands in: the sweep's count of what passed its `exp` (the receiver's own not-opened
    // count) and the fetch of bytes to open, after the decision. No sender's answer reads them.
    // At a relay, the half that hands envelopes on chooses them, and an answer finds the one it is for: both after what counts as held was decided.
    expect(naming(/SELECT [^"`]*(?:FROM|JOIN) peer_items\b/u)).toEqual(["#sweep", "#storedItem", "#openStored", "#handOn", "#homeAck"]);
    expect(naming(/(?:INSERT[A-Z ]* INTO|UPDATE|DELETE FROM) peer_items\b/u)).toEqual(["#block", "#sweep", "#keepItem", "#drop"]);
    // What decides names no stored envelope, and nothing that fetches or opens one.
    for (const name of ["frame", "#reachIds", "#checkable", "#unreached", "#openable", "#uncount", "rotated", "#senderView"]) {
      expect(method(DESK, name), name).not.toMatch(/#storedItem|#openStored|#open\(|envelope/u);
    }
    for (const name of ["frame", "#pass", "#reachIds", "#checkable", "#unreached", "#openable", "#uncount", "rotated"]) {
      expect(method(DESK, name), name).not.toMatch(/peer_items/u);
    }
    // A pass due: the count a device releases the secret by is of the ids no pass has reached, from `peer_seen`.
    expect(method(DESK, "frame")).toMatch(/openable: this\.#openableCount\(now\)/u);
    expect(method(DESK, "waits")).toMatch(/this\.#openableCount\(now\)/u);
    expect(method(DESK, "#openableCount")).not.toMatch(/peer_items/u);
    expect(method(DESK, "#openableCount")).toMatch(
      /FROM peer_seen WHERE kept = 1 AND exp > \? AND sender IN \(SELECT account FROM peer_contacts WHERE state IN \('ok', 'ahead'\)\)/u,
    );
    // Reached: by the key state alone, the core's reach through the chain's links (`peersReach`), and both counts go at once, stored or not.
    expect(method(DESK, "#reachIds")).toMatch(
      /if \(id !== undefined && keys\.peersReach\(id\.kid\)\) \{\s*this\.#sql\.exec\("UPDATE peer_seen SET kept = 0 WHERE seq = \?", entry\);/u,
    );
    // In a pass the half that decides runs first and is handed nothing of the half that opens, which writes nothing of what is kept of a sender.
    const pass = method(DESK, "#pass");
    const decided = pass.indexOf("await this.#reachIds(ask)");
    expect(decided).toBeGreaterThan(-1);
    expect(pass.indexOf("this.#openStored(after)")).toBeGreaterThan(decided);
    for (const name of ["#openStored", "#storedItem", "#drop", "#handle"]) {
      expect(method(DESK, name), name).not.toMatch(/(?:INSERT[A-Z ]* INTO|UPDATE|DELETE FROM) peer_(?:seen|senders)\b|#uncount|#keepSender/u);
    }
    // The devices are told of a taken id whether or not its envelope was kept: the same work for a sender that is blocked or not.
    const put = method(DESK, "put");
    // A relay's reach and hand-on stand beside it, the same work at the same moment (the home spec, rule 77).
    expect(put).toMatch(
      /if \(outcome\.taken !== undefined\) \{\s*this\.#reachHome\(this\.#host\.now\(\)\);\s*this\.#handSoon\(\);\s*this\.#host\.changed\(\);/u,
    );
    expect(put).not.toMatch(/outcome\.keep/u);
  });

  it("names the two lists the flag is made of only where they are kept, told and changed, so no new helper can read them for a sender", () => {
    const all = methods(DESK);
    const naming = (pattern: RegExp): string[] => [...all].filter(([, text]) => pattern.test(text)).map(([name]) => name);
    // The blocked and muted lists: taken from the backend's read, counted and paged for the devices, changed by a device, blocked, swept, and read for the
    // flag by `#listed` alone.
    // At a relay the runtime's snapshot replaces them (`#takeSnapshot`), but for the mutes a cloud Sylo left it (`#markFromCloud`), and at home it is built
    // from them (`homeLists`).
    expect(naming(/peer_lists/u)).toEqual([
      "#markFromCloud",
      "#takeBlocks",
      "#takeEntry",
      "#list",
      "#count",
      "#listed",
      "#block",
      "frame",
      "page",
      "#setListed",
      "#sweepMarks",
      "#takeSnapshot",
      "#snapshotListed",
      "homeLists",
    ]);
    // The test pairs, which admission is: kept with the account's own read, told to the devices, and read for the flag by `#admitted` alone.
    // At home they are the relay's read, told to the runtime (`#tellSelf`) and kept there as its own (`homeSelf`).
    expect(naming(/testPeers/u)).toEqual(["#self", "#readSelfAnswer", "#admitted", "frame", "#tellSelf", "homeSelf"]);
  });

  it("asks for a contact's record in the half of a pass that decides, for every sender it walks, and never in the half that opens stored envelopes", () => {
    const opening = method(DESK, "#openStored");
    // No record is read, and no contact is written, on the path that only stored envelopes take: a contact's state moves alike for a sender blocked or not.
    expect(opening).not.toMatch(/\bask\(|#ask\(|#readPage\(|#takeRecord\(|#takeCard\(|#refusedCard\(|#setState\(|#keepCard\(|#newerCard\(|peer_contacts/u);
    expect(method(DESK, "#pass")).toMatch(/this\.#openStored\(after\)/u);
    // The deciding half asks for every openable sender's record before it looks at the card, not only for one with no card.
    const checking = method(DESK, "#checkable");
    const asks = checking.indexOf("await ask(id.sender)");
    expect(asks).toBeGreaterThan(-1);
    expect(checking.indexOf("usableCard(")).toBeGreaterThan(asks);
    // And every method that writes a contact's row is one a device's frame or a record's read reaches, never one the stored envelopes do.
    const writers = [...methods(DESK)].filter(([, text]) => /(?:INSERT[A-Z ]* INTO|UPDATE|DELETE FROM) peer_contacts\b/u.test(text)).map(([name]) => name);
    for (const name of writers) {
      expect(method(DESK, "#openStored"), name).not.toContain(`${name}(`);
    }
  });
});

describe("the flag of rule 40 at a relay (the home spec, rule 77)", () => {
  it("reaches ids with one statement over what is kept of a sender and the contacts list, and nothing else", () => {
    const reach = method(DESK, "#reachHome");
    expect(reach).not.toMatch(FLAG);
    expect(reach).not.toMatch(/peer_items|peer_handed|peer_records|state IN|#storedItem|envelope/u);
    // Both counts go at once, stored or not, for every id of a sender with a pin, while the runtime is there to open.
    expect(reach.match(/UPDATE peer_seen SET [^"]*/gu)).toEqual([
      "UPDATE peer_seen SET kept = 0 WHERE kept = 1 AND exp > ? AND sender IN (SELECT account FROM peer_contacts)",
    ]);
    expect(reach).toMatch(/if \(this\.#host\.tunnel\?\.open\(\) === undefined\) \{\s*return;/u);
  });

  it("reaches no hand-on work in a put's turn: nothing it calls reads, encodes or sends an envelope to the runtime, and the tick is a timer's", () => {
    const handing = /#handLater\(|#handOn\(|#handOne\(|#handing\b|toHome\(|peerItemFrame\(|fitLine\(/u;
    for (const name of [
      "put",
      "#loadChain",
      "#store",
      "#sweep",
      "#senderView",
      "#sender",
      "#keepTaken",
      "#keepItem",
      "#keepSender",
      "#reachHome",
      "#handSoon",
    ]) {
      expect(method(DESK, name), name).not.toMatch(handing);
    }
    const soon = method(DESK, "#handSoon");
    expect(soon).toMatch(
      /this\.#handTimer = setTimeout\(\(\) => this\.#tick\(\), \(Math\.floor\(now \/ HAND_EVERY_MS\) \+ 1\) \* HAND_EVERY_MS - now \+ jitter\);/u,
    );
    expect(soon).not.toMatch(/this\.#host\.now\(\)|peer_items|envelope/u);
  });

  it("reads what a cloud Sylo left it only where envelopes are handed on and where the runtime names an account, never for a sender's answer or counts", () => {
    const naming = [...methods(DESK)].filter(([, text]) => /peer_from_cloud/u.test(text)).map(([name]) => name);
    expect(naming).toEqual(["#markFromCloud", "#named", "#handOn", "#takeSnapshot"]);
  });

  it("reaches an id a put took, and only records that there may be work to hand on, whether or not its envelope was kept", () => {
    const put = method(DESK, "put");
    expect(put).toMatch(
      /if \(outcome\.taken !== undefined\) \{\s*this\.#reachHome\(this\.#host\.now\(\)\);\s*this\.#handSoon\(\);\s*this\.#host\.changed\(\);/u,
    );
    expect(put).not.toMatch(/outcome\.keep|outcome\.charge/u);
  });

  it("hands envelopes on, answers acks and runs the runtime's asks writing nothing of a sender and reading no flag", () => {
    for (const name of [
      "homeOpened",
      "fromHome",
      "homeDue",
      "homeAlarm",
      "#homeFrame",
      "#handLater",
      "#handOn",
      "#handSafely",
      "#handOne",
      "#unhand",
      "#waitHanded",
      "#record",
      "#askRecord",
      "#homeState",
      "#homeAck",
      "#homeReady",
      "#readyCode",
      "#homePut",
      "#standingCode",
      "#countPut",
      "#putResult",
      "#handSoon",
      "#tick",
    ]) {
      const text = method(DESK, name);
      expect(text, name).not.toMatch(FLAG);
      expect(text, name).not.toMatch(/(?:INSERT[A-Z ]* INTO|UPDATE|DELETE FROM) peer_(?:seen|senders)\b|#keepSender|#keepTaken|#uncount/u);
    }
    // The lists the runtime tells go through the one door a device's change does, so the flag's lists keep their writers.
    expect(method(DESK, "#homeList")).toMatch(/await this\.set\(set\);/u);
    expect(method(DESK, "#homeList")).not.toMatch(/peer_lists|peer_seen|peer_senders/u);
    // An answer to an envelope that was handed deletes it through `#drop`, and nothing else of the store.
    expect(method(DESK, "#homeAck").match(/(?:INSERT[A-Z ]* INTO|UPDATE|DELETE FROM) peer_\w+/gu)).toEqual(["DELETE FROM peer_handed"]);
  });
});

describe("the relay's lists at home (the home spec, rules 77 and 78)", () => {
  it("are told only by a device's change and by the snapshot at a tunnel's start, never from an answer to an envelope", () => {
    const all = methods(DESK);
    const naming = (pattern: RegExp): string[] => [...all].filter(([, text]) => pattern.test(text)).map(([name]) => name);
    expect(naming(/listFrame\(/u)).toEqual(["set"]);
    expect(naming(/snapshotParts\(/u)).toEqual(["homeLists"]);
    expect(naming(/type: "peer_(?:list|snapshot)"/u)).toEqual([]);
    // Nothing the runtime does with a handed envelope reaches them.
    for (const name of ["homeItem", "#homeItem", "#takeHanded", "#takeHandedPin", "#openHanded", "#storedAt", "#handle", "#open", "#takeRecord", "#takeCard"]) {
      expect(method(DESK, name), name).not.toMatch(/peer_list|listFrame|snapshotParts|homeLists|this\.set\(|#setContact|#setListed/u);
    }
  });

  it("are changed at a relay from an answer to an envelope never: an answer moves a contact's state at most", () => {
    expect(method(DESK, "#homeAck")).not.toMatch(/peer_contacts|peer_lists|this\.set\(|#homeList|#takeSnapshot/u);
  });

  it("tells the relay from these methods alone, each only the frames it may", () => {
    const all = methods(DESK);
    const telling = [...all].filter(([, text]) => /relay\??\.tell\(/u.test(text)).map(([name]) => name);
    expect(telling).toEqual(["set", "homeLists", "#tellState", "#homeItem", "#openHanded"]);
    const kinds = (name: string): string[] => [...new Set(method(DESK, name).match(/type: "peer_\w+"/gu) ?? [])].sort();
    // `set` tells a device's change (`listFrame`) and the contact's state (`#tellState`); `homeLists` the snapshot's parts (`snapshotParts`).
    expect(method(DESK, "set")).toMatch(/relay\?\.tell\(listFrame\(frame\)\)/u);
    expect(kinds("set")).toEqual([]);
    expect(method(DESK, "homeLists")).toMatch(/const parts = snapshotParts\(/u);
    expect(kinds("homeLists")).toEqual([]);
    expect(kinds("#tellState")).toEqual(['type: "peer_state"']);
    expect(kinds("#homeItem")).toEqual(['type: "peer_ack"']);
    expect(kinds("#openHanded")).toEqual(['type: "peer_ack"']);
  });

  it("lifts no block from a snapshot: its methods unblock nothing and go through no device's door", () => {
    for (const name of ["#snapshotPart", "#takeSnapshot", "#snapshotContact", "#snapshotListed", "#dropStaged"]) {
      const text = method(DESK, name);
      expect(text, name).not.toMatch(
        /gone = 1|DELETE FROM peer_lists WHERE list = 'blocked'|list = 'blocked' AND account = \? AND gone = 1|#setListed|this\.set\(|#takeEntry|#takeBlocks/u,
      );
    }
    // The muted list is the one it replaces; blocks it only adds.
    expect(method(DESK, "#takeSnapshot").match(/DELETE FROM peer_lists[^"]*/gu)).toEqual([
      "DELETE FROM peer_lists WHERE list = 'muted' AND account NOT IN (SELECT account FROM peer_from_cloud WHERE kind = 'muted')",
    ]);
  });

  it("hands one envelope a turn, the event loop running between", () => {
    expect(method(DESK, "#handOn")).toMatch(/for \(const \{ seq \} of rows\) \{[\s\S]*?await yieldTurn\(\);[\s\S]*?#handSafely\(/u);
  });
});
