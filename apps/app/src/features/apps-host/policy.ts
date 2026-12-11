/**
 * What makes an app's view safe, as strings. An app is a self-contained web document that may run script and draw, and reach nothing past itself:
 * no network, no navigation, nothing of the host's. Two documents hold it (./document.ts), each under a policy set before any app byte.
 */

/** The app's own policy: scripts and styles inline, pictures and fonts as data, nothing from the network, no frames, a form that navigates nowhere. */
export const APP_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "connect-src 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "worker-src 'none'",
].join("; ");

/**
 * The outer document's policy. The app's frame is a `srcdoc` document and so inherits it, on top of its own: both must allow what an app may use, so the
 * pictures and fonts the app's policy allows are allowed here too (without them `default-src 'none'` here silently refuses an app's `data:` image).
 * `frame-src 'none'` is the navigation guard on the web: the embedding document's policy refuses every load of the
 * app's frame after its first, so a link, `location.href =`, a meta refresh or a form takes the app nowhere (and sends nothing out in an address).
 */
export const HOST_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "connect-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "object-src 'none'",
].join("; ");

/**
 * What a frame may be given by the browser's own permission system, all refused by name (a frame with an opaque origin gets none of them anyway; this
 * keeps it so if the sandbox ever changes): the host never answers a prompt on an app's behalf.
 */
export const APP_ALLOW =
  "accelerometer autoplay bluetooth camera clipboard-read clipboard-write display-capture encrypted-media fullscreen gamepad geolocation gyroscope hid idle-detection magnetometer microphone midi payment publickey-credentials-get screen-wake-lock serial usb web-share xr-spatial-tracking"
    .split(" ")
    .map((feature) => `${feature} 'none'`)
    .join("; ");

/**
 * The sandbox of every frame that holds an app: its scripts run and its forms fire `submit` (so an `onsubmit` handler works); an opaque origin, no popups, no
 * top navigation. A form still goes nowhere: `form-action 'none'` above refuses its navigation, and the shim cancels a submit nothing handled.
 */
export const APP_SANDBOX = "allow-scripts allow-forms";
