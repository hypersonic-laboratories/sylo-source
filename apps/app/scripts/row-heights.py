#!/usr/bin/env python3
"""row-heights.py: fails when a row of the chat list is taller than the list's own content (the blank Chat of text size 2.0).

  row-heights.py check <view-tree.txt>          the verdict on one `dumpsys activity top` capture (exit 1 when a row is too tall)
  row-heights.py run <out-dir> [scale ...]      on an Android device: Chat at each text size (default 1.0 1.3 1.5 1.8 2.0 2.09), cold started at
                                                each, then changed live through them, at its end and up the thread; a capture and the
                                                verdict per step; exit 1 when any step fails or its screenshot has no words in the thread

The list is the tallest view with ten or more direct children (Legend List's layer: one absolutely placed container per row). Every container's bottom
edge must lie inside the layer: a row that takes its height from the list (a style that grows, in a layout that stacked into a column, was
403,000 px tall at text size 2.0 and painted over the thread) lies far past it. tools/src/list-row-growth.test.ts is the static twin.

`run` needs adb on PATH (or ADB="adb -s <serial>"), the app (APP, default im.sylo.app.dev) signed in on an account whose Chat has a
"Remembered" capsule, a card and a long answer, and tesseract and ImageMagick for the blank-thread check. The device's text size is left at 1.0.
"""
import os
import re
import shlex
import subprocess
import sys
import time

ADB = shlex.split(os.environ.get("ADB", "adb"))
APP = os.environ.get("APP", "im.sylo.app.dev")
NODE = re.compile(r"([\w.]+)\{(\w+) (\S+) (\S+) (-?\d+),(-?\d+)-(-?\d+),(-?\d+)")


def parse(text):
    """The views of the app's window as (depth, class, left, top, right, bottom)."""
    lines = text.split("\n")
    start = next((i for i, line in enumerate(lines) if ".MainActivity" in line and APP in line), None)
    if start is None:
        return []
    nodes = []
    for line in lines[start:]:
        m = NODE.search(line)
        if m:
            nodes.append((len(line) - len(line.lstrip()), m.group(1).split(".")[-1], *(int(m.group(i)) for i in (5, 6, 7, 8))))
    return nodes


def verdict(nodes):
    """(ok, summary) for the chat list in a capture."""
    children = {}
    stack = []
    for i, node in enumerate(nodes):
        while stack and nodes[stack[-1]][0] >= node[0]:
            stack.pop()
        if stack:
            children.setdefault(stack[-1], []).append(i)
        stack.append(i)
    layer = None
    for parent, kids in children.items():
        rows = [k for k in kids if nodes[k][1] == "ReactViewGroup"]
        height = nodes[parent][5] - nodes[parent][3]
        if len(rows) >= 10 and (layer is None or height > layer[1]):
            layer = (parent, height, rows)
    if layer is None:
        return False, "no list found"
    _, height, rows = layer
    over = [k for k in rows if nodes[k][5] - nodes[k][3] > height + 2 or nodes[k][5] > height + 2]
    worst = max(rows, key=lambda k: nodes[k][5])
    return not over, f"layer={height}px rows={len(rows)} worst_bottom={nodes[worst][5]}px worst_h={nodes[worst][5] - nodes[worst][3]}px over={len(over)}"


def adb(*args, binary=False):
    out = subprocess.run([*ADB, *args], capture_output=True, check=False).stdout
    return out if binary else out.decode("latin-1")


def words_in_thread(png):
    """Letters and digits tesseract reads in the thread's band of a screenshot: the header and the composer alone read about a dozen."""
    band = png.replace(".png", ".band.png")
    subprocess.run(["magick", png, "-gravity", "North", "-crop", "100%x1700+0+330", "+repage", band], check=False)
    text = subprocess.run(["tesseract", band, "-"], capture_output=True, check=False).stdout.decode("utf-8", "replace")
    return len(re.sub(r"[^A-Za-z0-9]", "", text))


def dismiss_sheets():
    """A 'While you were away' sticker sheet covers the thread on a fresh day: back dismisses it."""
    for _ in range(3):
        adb("shell", "uiautomator", "dump", "/sdcard/rh-ui.xml")
        if not re.search(r"While you were away|stickers collected", adb("shell", "cat", "/sdcard/rh-ui.xml"), re.I):
            return
        adb("shell", "input", "keyevent", "4")
        time.sleep(2)


def step(out, name, failures):
    png = f"{out}/{name}.png"
    with open(png, "wb") as f:
        f.write(adb("exec-out", "screencap", "-p", binary=True))
    dump = adb("shell", "dumpsys", "activity", "top")
    with open(f"{out}/{name}.top.txt", "w", encoding="latin-1") as f:
        f.write(dump)
    ok, summary = verdict(parse(dump))
    words = words_in_thread(png)
    good = ok and words >= 40
    if not good:
        failures.append(name)
    print(f"{'ok' if good else 'FAIL'} {name}: {summary} words={words}", flush=True)


def cold(scale):
    adb("shell", "am", "force-stop", APP)
    adb("shell", "settings", "put", "system", "font_scale", scale)
    time.sleep(2)
    adb("shell", "monkey", "-p", APP, "-c", "android.intent.category.LAUNCHER", "1")
    time.sleep(16)
    dismiss_sheets()
    time.sleep(2)


def walk(out, prefix, failures, ups=(0, 5, 5, 5, 5)):
    """At the thread's end, then up it a few flings at a time (a Remembered capsule comes into range on the way)."""
    for k, flings in enumerate(ups):
        for _ in range(flings):
            adb("shell", "input", "swipe", "540", "700", "540", "1900", "250")
            time.sleep(0.6)
        time.sleep(2)
        step(out, f"{prefix}-up{k}", failures)


def run(out, scales):
    os.makedirs(out, exist_ok=True)
    failures = []
    try:
        for scale in scales:
            cold(scale)
            walk(out, f"cold{scale}", failures)
        cold("1.0")
        for scale in [*scales, "1.0"]:
            adb("shell", "settings", "put", "system", "font_scale", scale)
            time.sleep(7)
            dismiss_sheets()
            step(out, f"live{scale}-end", failures)
        walk(out, "liveback", failures)
    finally:
        adb("shell", "settings", "put", "system", "font_scale", "1.0")
    print("row-heights:", "FAIL " + ", ".join(failures) if failures else "PASS")
    return 1 if failures else 0


if __name__ == "__main__":
    if len(sys.argv) >= 3 and sys.argv[1] == "check":
        ok, summary = verdict(parse(open(sys.argv[2], encoding="latin-1").read()))
        print(("ok " if ok else "FAIL ") + summary)
        sys.exit(0 if ok else 1)
    if len(sys.argv) >= 3 and sys.argv[1] == "run":
        sys.exit(run(sys.argv[2], sys.argv[3:] or ["1.0", "1.3", "1.5", "1.8", "2.0", "2.09"]))
    sys.exit(__doc__)
