import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";

// The list's one sideways pan (./SwipeReply.tsx) is two swipes: the reply to the right and every row's time to the left. It runs on the UI thread with the
// native gesture library, which a node test cannot mount, so the pure decisions are held by sidechats/swipe-arbitration.test.ts and this reads the source for the
// wiring they depend on, the way a revert would break it: the lock decides once, the vertical scroll still wins, the tables keep their own sideways swipe.
const source = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
const swipe = source("./SwipeReply.tsx");
const rows = source("./Messages.tsx");

describe("the swipe to the left and the swipe to the right share one pan, and the first 10 pt decide", () => {
  it("is one pan: no second detector per direction (a reply and a reveal pan would both be mounted, and would race)", () => {
    expect(swipe.match(/usePanGesture\(/gu)).toHaveLength(1);
    expect(swipe).toContain("<InterceptingGestureDetector gesture={pan}>");
  });

  it("takes hold either way after 10 pt, and gives way to a vertical scroll first", () => {
    expect(swipe).toContain("activeOffsetX: [-REVEAL_PAN.activateX, REPLY_PAN.activateX],");
    expect(swipe).toContain("failOffsetY: [-REPLY_PAN.failY, REPLY_PAN.failY],");
    expect(swipe).toContain("manualActivation: true,");
  });

  it("asks the one decision (`panLock`) before activating, and keeps what it decided until the finger lifts", () => {
    expect(swipe).toContain("panLock(onBubble.get(), dx, t.absoluteY - fromY.get(), touchSeen.get())");
    expect(swipe).toContain('lock.set(decided === "reply" ? 1 : 2);');
    // the update and release follow the lock, never the direction the finger drifts to
    expect(swipe).toContain("if (lock.get() === 2) {");
    expect(swipe).toContain("if (lock.get() !== 1) return;");
    // a new touch and the end of the gesture both clear it
    expect(swipe.match(/lock\.set\(0\);/gu)?.length).toBeGreaterThanOrEqual(2);
  });

  it("never ends the JS touch report with the pan: a pan finalizes when it fails, with the finger still down, and the times' swipe waits on that report", () => {
    const end = swipe.slice(swipe.indexOf("onFinalize"), swipe.indexOf("onUpdate: (e)"));
    expect(end).toContain("lock.set(0);");
    expect(end).not.toMatch(/onBubble|touchSeen/u);
    // a new finger clears the last one's report instead (../sidechats/touch-report.ts)
    expect(swipe.slice(swipe.indexOf("onTouchesDown"), swipe.indexOf("onTouchesMove: (e)"))).toContain("fingerDown(e);");
  });

  it("lets a table that can still scroll that way keep the swipe, in each direction", () => {
    expect(swipe).toContain("Math.abs(dx) >= TABLE_SWIPE.decideAt && yieldToTable(e, raw > 0)");
    expect(source("../sidechats/table-hold.ts")).toContain("toEnd ? tableAway.get() : tableAhead.get()");
    // both tables (the document's, the chat reply's) write both ways through the one helper, so neither can leave the times' swipe out
    for (const file of ["./ui/UiTable.tsx", "../../fx/useSidewaysPan.ts"]) {
      const table = source(file);
      expect(table, file).toContain("tableHolds(offset.get(), farthest.get());");
      expect(table, file).toContain("tableLetGo();");
      expect(table, file).not.toMatch(/tableAway\.set/u);
    }
  });

  it("never leaves the pan undecided once the answer is known: a scroll or a pass fails it, so no native scroller waits behind a pan that holds the touch", () => {
    const move = swipe.slice(swipe.indexOf("onTouchesMove"), swipe.indexOf("onBegin"));
    expect(move).toMatch(/decided === "scroll" \|\| decided === "pass"[\s\S]*GestureStateManager\.fail\(e\.handlerTag\)/u);
    // the table's own direction is the finger's, which is not the end's in a right-to-left layout
    expect(move).toContain("const raw = t.absoluteX - fromX.get();");
    expect(move).not.toContain("yieldToTable(e, dx > 0)");
  });

  it("gives the map's cards the strip's own pan too, and follows a choice made on the full-screen map", () => {
    const map = source("./ui/UiMap.tsx");
    expect(map).toContain("useSidewaysPan({ step");
    expect(map).toContain("<VirtualGestureDetector gesture={pan}>");
    expect(map).toContain("scrollEnabled={!hold.grouped}");
    expect(map).not.toMatch(/<ScrollView\b/u);
    expect(map).toContain("to(selected, true)");
  });

  it("gives every sideways scroller in a message (code, diffs, tiles, the cards strip) the table's own pan, not a native scroll view over the list's pan", () => {
    for (const file of [
      "../../fx/StreamingText.tsx",
      "./cards/artifacts/CodeView.tsx",
      "./cards/artifacts/DiffCard.tsx",
      "./cards/artifacts/DocumentMarkdown.tsx",
      "./ui/parts.tsx",
    ]) {
      const text = source(file);
      expect(text, file).toContain("<SidewaysScroll");
      expect(text, file).not.toMatch(/<ScrollView\b/u);
    }
    const scroller = source("./SidewaysScroll.tsx");
    expect(scroller).toContain("useSidewaysPan");
    expect(scroller).toContain("<VirtualGestureDetector gesture={pan}>");
    expect(scroller).toContain("scrollEnabled={!grouped}");
    expect(scroller).not.toContain("onTouchStart");
    const strip = source("./cards/CardsStrip.tsx");
    expect(strip).toContain("useSidewaysPan({ step");
    expect(strip).toContain("scrollEnabled={!hold.grouped}");
    expect(strip).not.toContain("sidewaysTouch");
    // the JS touch reports of a scroller are gone: no scroller's sideways owner is decided by a late report
    const report = source("../sidechats/touch-report.ts");
    expect(report).not.toContain("onScroller");
    expect(report).not.toContain("sidewaysTouch");
    // a strip lands on a card whichever way the finger lifts: a drag, a flick that only the finger-up carries, and a tap on a settling strip (not stopped mid-card)
    const hook = source("../../fx/useSidewaysPan.ts");
    expect(hook.match(/snapTarget\(/gu)?.length).toBeGreaterThanOrEqual(2);
    expect(hook).toContain("if (step <= 0) cancelAnimation(offset);");
  });

  it("starts a new swipe from where the rows are, not from a spring that was left undone", () => {
    expect(swipe).toContain('if (decided === "reveal") cancelAnimation(rx);');
    const begin = swipe.slice(swipe.indexOf("onBegin"), swipe.indexOf("onFinalize"));
    expect(begin).not.toContain("cancelAnimation(rx)");
  });

  it("arms and replies only in the reply's lock, and the times' lock replies to nothing", () => {
    const update = swipe.slice(swipe.indexOf("onUpdate: (e)"), swipe.indexOf("onDeactivate"));
    expect(update.indexOf("lock.get() === 2")).toBeLessThan(update.indexOf("armed.set(a)"));
    const done = swipe.slice(swipe.indexOf("onDeactivate"), swipe.indexOf("const slide"));
    expect(done.indexOf("lock.get() === 2")).toBeLessThan(done.indexOf("if (go) scheduleOnRN(fire)"));
  });
});

describe("the times come out on every message row", () => {
  it("each message row slides with the rows and shows its own time, from the thread's own clock", () => {
    expect(rows).toContain("<SwipeSlide swipe={swipe} said={saidAt.said} style={styles.userSwipe}>");
    expect(rows).toContain("<SwipeSlide swipe={swipe} said={saidAt.said}>");
    expect(swipe).toContain("mine ? slide : reveal?.rows");
    expect(swipe).toContain("{said === undefined ? null : <TimeSlot at={said} />}");
    // the row that has the finger follows the reply and the times both
    expect(swipe).toContain("translateX: x.get() + rx.get()");
  });

  it("draws a time only while they are out, and with one shared style for all of them (no animated value per row)", () => {
    expect(swipe).toContain("if (!on) return null;");
    const row = swipe.slice(swipe.indexOf("function TimeSlot"), swipe.indexOf("/** The reply arrow"));
    expect(row).not.toMatch(/useAnimatedStyle|makeMutable|useSharedValue/u);
  });

  it("has no swipe on the web, where the mouse has the hover time", () => {
    expect(source("./SwipeSlide.web.tsx")).toContain("said?: number");
    expect(source("./SwipeReply.web.tsx")).not.toContain("usePanGesture");
  });
});
