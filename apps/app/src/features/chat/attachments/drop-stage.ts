// Which dropped files the chat stages (./use-drop-in.ts).

/** A dialog over the page (a confirm, a picker) is not the chat's: it claims no files. */
const MODAL = "[role=dialog],[aria-modal=true]";

/**
 * The routes a drop may be staged on the chat under: Chat's own page, and the routes whose panel docks beside it (a task, an idea, the live browser).
 * Any other route over Chat (Settings, a call, an email, a document, Your Sylo) is a page of its own, and a file dropped on it is not for the chat behind.
 */
const CHAT_ROUTES = /^\/(?:chat|task\/[^/]+|idea|browser)\/?$/;

/** A Remote run's thread (`/code/<id>`, not the new-session or settings page): where a drop is staged on the composer that takes pictures and files there. */
export const REMOTE_THREAD_ROUTE = /^\/code\/(?!new\/?$|settings\/?$)[^/]+\/?$/;

/**
 * Whether a drop that landed on `target` is staged on the chat: Chat's tab is the one on show (a docked panel's route over it leaves it on show:
 * `useScreenFocused` goes false under any route pushed over the tabs, so it cannot be the test), the route is Chat's or a docked panel's (`path`: the
 * address now), and the drop is not on a dialog over the page. In every case the page cancels the drop, so the browser never opens the file in
 * place of the app.
 */
export function stagesDrop(
  chatOnShow: boolean,
  target: { closest: (selector: string) => unknown } | null,
  path: string,
  routes: RegExp = CHAT_ROUTES,
): boolean {
  return chatOnShow && routes.test(path) && !target?.closest(MODAL);
}
