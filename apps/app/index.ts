// The entry is one line: src/boot/start decides how the app starts. On the web (start.web.ts) this file is the first download, a few KB: it asks for the
// app's chunk before anything else (the build's preload hint, scripts/web-preload.mjs, has the browser fetching it in parallel already), then draws the kept
// chat (src/boot/paint). On the phones (start.ts) it reads the app in, in the order it always did. Metro picks the file by platform, as it does for no-eval.
// biome-ignore lint/correctness/useImportExtensions: without an extension, Metro takes start.web.ts on the web and start.ts on phones.
import "./src/boot/start";
