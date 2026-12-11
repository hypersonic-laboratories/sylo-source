// The phones: the app is read with the entry, as ordinary imports, in the order index.ts had them before the web's split (start.web.ts). A process a push
// woke runs this and nothing else, so the notice task is registered before the app boots, exactly as before.
import "./app.ts";
