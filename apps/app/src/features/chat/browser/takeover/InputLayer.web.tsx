// The picture's input on the web and in the desktop app: a mouse is a mouse (hover moves the pointer, buttons are the box's buttons, the wheel
// scrolls the page), and a finger or a pen goes to the gesture recogniser, as on a phone. A key press goes to the page too: see ProxyKeyboard.

import { t } from "@lingui/core/macro";
import { useEffect, useRef } from "react";
import { useLanguageUpdates } from "@/i18n/Provider";

import { BUTTON, nekoInput } from "../../../../core/browser/input";
import type { Takeover } from "./use-takeover";

const BUTTONS = [BUTTON.left, BUTTON.middle, BUTTON.right] as const;

export function InputLayer({ takeover }: { takeover: Takeover }) {
  useLanguageUpdates();
  const { gestures, driver } = takeover;
  const ref = useRef<HTMLDivElement | null>(null);
  const touching = useRef(new Set<number>());

  // The layer is mounted only over a live picture (TakeoverStage): when the picture dims it goes, and a finger down must not stay down in the recogniser.
  useEffect(
    () => () => {
      gestures.cancel();
      driver.release();
    },
    [gestures, driver],
  );

  // A wheel listener that isn't passive, so the page doesn't scroll under the picture.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? r.height : 1;
      driver.wheel({ x: e.clientX - r.left, y: e.clientY - r.top }, e.deltaX * unit, e.deltaY * unit);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [driver]);

  const local = (e: React.PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const remote = (e: React.PointerEvent) => driver.remote(local(e));

  const onDown = (e: React.PointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (e.pointerType === "mouse") {
      const at = remote(e);
      const button = BUTTONS[e.button];
      if (button === undefined) return;
      driver.raw([nekoInput.move(at.x, at.y), nekoInput.button(button, true)], at, true);
      return;
    }
    touching.current.add(e.pointerId);
    const at = local(e);
    gestures.down(e.pointerId, at.x, at.y);
  };
  const onMove = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse") {
      const at = remote(e);
      driver.raw([nekoInput.move(at.x, at.y)], at, e.buttons !== 0);
      return;
    }
    if (!touching.current.has(e.pointerId)) return;
    const at = local(e);
    gestures.move(e.pointerId, at.x, at.y);
  };
  const onUp = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse") {
      const at = remote(e);
      const button = BUTTONS[e.button];
      if (button === undefined) return;
      driver.raw([nekoInput.move(at.x, at.y), nekoInput.button(button, false)], at, false);
      return;
    }
    if (touching.current.delete(e.pointerId)) {
      gestures.up(e.pointerId);
      // the last finger is up: the box's pointer leaves the page (a touch screen has no hover to keep)
      if (touching.current.size === 0) driver.release();
    }
  };
  const onCancel = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse") return;
    touching.current.delete(e.pointerId);
    gestures.cancel();
    driver.release();
  };

  return (
    <div
      ref={ref}
      role="application"
      aria-label={t`The browser. Click and type to use the page.`}
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onCancel}
      onContextMenu={(e) => e.preventDefault()}
      style={{ position: "absolute", inset: 0, touchAction: "none", userSelect: "none", cursor: "default" }}
    />
  );
}
