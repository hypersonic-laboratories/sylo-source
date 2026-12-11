// The popup, and the page a fresh install opens: they draw what the service worker says of the pairing, which it starts by itself. There is nothing to
// fill in and nothing to press but Try again after a pairing ended. They hold no key, no token and no grant: those live in the service worker.

import type { CopyKey } from "@sylo/protocol/box/chrome-config";
import { qrMatrix, qrPath } from "../../app/src/core/pairing/qr.ts";
import { buildChoice } from "./pair-build.ts";
import type { PopupState } from "./pair-host.ts";
import { PORT_NAME } from "./pair-port.ts";
import { type View, viewOf } from "./popup-model.ts";
import { CONFIG_KEY, copyOf } from "./remote-config.ts";

const root = document.getElementById("app");
let port: chrome.runtime.Port | undefined;
let state: PopupState = { phase: "idle" };
// The person chose the phone's code on a view that offered it as the second choice.
let phone = false;
const technical = buildChoice().details === true;
// The lines the cloud worded, kept by the service worker in storage (remote-config.ts): this page only reads them, and draws them as text.
let copy: Readonly<Partial<Record<CopyKey, string>>> = {};
void chrome.storage.local
  .get([CONFIG_KEY])
  .then((kept) => {
    copy = copyOf(kept[CONFIG_KEY]);
    draw();
  })
  .catch(() => undefined);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[CONFIG_KEY] !== undefined) {
    copy = copyOf(changes[CONFIG_KEY].newValue);
    draw();
  }
});
let tick: ReturnType<typeof setInterval> | undefined;

function onMessage(message: unknown): void {
  const said = message as { type?: string; state?: PopupState };
  if (said.type === "state" && said.state !== undefined) {
    state = said.state;
    draw();
  }
}

// The service worker renews a code that lapses only while a page is open on it and looked at: a tab left in the background closes its line, so a
// pairing is not renewed for no one to see, and opens it again when the person comes back.
function open(): void {
  if (port !== undefined) {
    return;
  }
  const opened = chrome.runtime.connect({ name: PORT_NAME });
  port = opened;
  opened.onMessage.addListener(onMessage);
  opened.onDisconnect.addListener(() => {
    if (port === opened) {
      port = undefined;
    }
  });
}
function hide(): void {
  port?.disconnect();
  port = undefined;
}
document.addEventListener("visibilitychange", () => (document.hidden ? hide() : open()));
if (!document.hidden) {
  open();
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: { text?: string; className?: string } = {}, ...children: Node[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props.text !== undefined) {
    node.textContent = props.text;
  }
  if (props.className !== undefined) {
    node.className = props.className;
  }
  node.append(...children);
  return node;
}

function button(label: string, onClick: () => void, className?: string): HTMLButtonElement {
  const node = el("button", { text: label, ...(className === undefined ? {} : { className }) });
  node.type = "button";
  // Only a press by the person counts: a click a script made does nothing.
  node.addEventListener("click", (event) => {
    if (event.isTrusted) {
      onClick();
    }
  });
  return node;
}

function qr(link: string): SVGElement {
  const { side, d } = qrPath(qrMatrix(link));
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${side} ${side}`);
  svg.setAttribute("class", "qr");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "A QR code of the pairing link");
  svg.setAttribute("shape-rendering", "crispEdges");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", d);
  path.setAttribute("fill", "#000");
  svg.append(path);
  return svg;
}

function draw(): void {
  if (root === null) {
    return;
  }
  const view = viewOf(state, Date.now(), { technical, copy, phone });
  root.replaceChildren(...parts(view));
  clearInterval(tick);
  if (view.secondsLeft !== undefined) {
    tick = setInterval(() => {
      if (state.phase === "pairing") {
        const now = viewOf(state, Date.now(), { technical, copy, phone });
        const left = root.querySelector<HTMLElement>("[data-left]");
        if (left !== null && now.secondsLeft !== undefined) {
          left.textContent = leftLine(now.secondsLeft);
        }
      }
    }, 1000);
  }
}

function countdown(seconds: number): HTMLElement {
  const node = el("div", { text: leftLine(seconds), className: "small" });
  node.dataset.left = "";
  return node;
}

function leftLine(seconds: number): string {
  return `A new code replaces this in ${seconds} seconds.`;
}

function connectedParts(view: View): Node[] {
  const status = [
    ...(view.standing === undefined
      ? []
      : [el("div", { className: "row" }, el("span", { className: view.isOnline === true ? "dot online" : "dot" }), el("span", { text: view.standing }))]),
    ...(view.joined === undefined ? [] : [el("p", { text: view.joined, className: "small" })]),
    ...(view.watching === undefined ? [] : [el("p", { text: view.watching })]),
  ];
  const hint = view.hint === undefined ? [] : [el("p", { text: view.hint, className: "small" })];
  if (view.undo !== undefined) {
    return [...status, button(view.undo.button, () => port?.postMessage({ type: "undo" })), ...hint];
  }
  if (view.disconnect === undefined) {
    return [...status, ...hint];
  }
  // At once: a misclick is undone by the Undo that follows, not asked about first.
  return [...status, button(view.disconnect.button, () => port?.postMessage({ type: "disconnect" }), "plain"), ...hint];
}

function parts(view: View): Node[] {
  const head = [el("h1", { text: view.title }), el("p", { text: view.body })];
  switch (view.kind) {
    case "starting":
      return head;
    case "waiting":
      return [
        ...head,
        ...(view.phone === undefined
          ? []
          : [
              button(view.phone.button, () => {
                phone = true;
                draw();
              }),
            ]),
      ];
    case "code":
      return [
        ...head,
        ...(view.link === undefined ? [] : [qr(view.link)]),
        el("div", { text: view.code ?? "", className: "code" }),
        ...(view.also === undefined ? [] : [el("p", { text: view.also, className: "small" })]),
        ...(view.secondsLeft === undefined ? [] : [countdown(view.secondsLeft)]),
      ];
    case "elsewhere":
      return [
        ...head,
        ...(view.phone === undefined
          ? []
          : [
              button(view.phone.button, () => {
                phone = true;
                draw();
              }),
            ]),
      ];
    case "ended":
      return [
        ...head,
        button(view.again ?? "Try again", () => {
          open();
          port?.postMessage({ type: "retry" });
        }),
      ];
    case "connected":
      return [...head, ...connectedParts(view)];
  }
}

draw();
