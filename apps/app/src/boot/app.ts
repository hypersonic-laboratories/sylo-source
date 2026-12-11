// What index.ts did before the web's entry was split: the whole app. The web reads this as a chunk of its own (start.web.ts asks for it first thing);
// the phones read it with the entry (start.ts). The order of the lines is the order of the app's start, so it stays as it was.

// The web keeps zod from compiling schemas before any schema is made (its content policy forbids that), so this goes first.
import "../core/security/no-eval";
// Sylo Dev only (a no-op in every other build): the scheduling calls are wrapped before anything else asks for a timer, so the developer screen's JavaScript profile sees them.
import "../core/diagnostics/js-busy-install.ts";
// The app's own setup runs first, then expo-router mounts the screens in src/app. Sylo Dev's native-build check goes before both.
import { bootApp } from "../core/dev-build/boot-app.ts";
// On the web (and in the desktop's webview) Inter is one family with real weights, registered first of all, before any screen draws in it (core/theme/inter-faces.ts);
// expo-font's own web registration has no weights. The phones keep one family per weight, which SessionBridge loads with expo-font.
import "../core/theme/boot-fonts.ts";
// A process a push woke runs this entry and nothing else: the task that opens a sealed notice is registered before the app boots.
import "../core/notifications/register-notice-task";

// The web asks for its late chunk first thing when the address needs it (src/lazy/prefetch.web.ts); phones' file does nothing. A require, so the entry's own
// type-checked project (src/core) does not take in the screens.
require("../lazy/prefetch.ts");

bootApp();
