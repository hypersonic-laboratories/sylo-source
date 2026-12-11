/**
 * What Android's Back does between the tabs (the shell in app/(app)/_layout.tsx): it goes to the tab the person was on before, as the system's
 * Back goes to the screen before, and from the first one it leaves the app to the home screen. The router's own default sends every tab back to
 * the first one, so a button that opens Chat from another tab (a source in Mepedia, a notification, a link, the sidebar) left nothing to go back to
 * and Back from Chat closed the app.
 *
 * - A tab is in the history once: going back to it moves it to the end, so Chat → Today → Chat → Back is Today, then home.
 * - A tab keeps its own pages (each is a stack), so Back to Mepedia lands on the page the person was reading.
 */
export const TAB_BACK_BEHAVIOR = "history" as const;

/**
 * The web's: every tab press is one more entry in the tab navigator's history, so the browser's Back is the navigator's. With the router's default
 * (`firstRoute`), pressing Chat shortens that history, and expo-router's web linking writes a shorter history as `history.go(-1)`: the press left the
 * app for about:blank in a fresh tab. `fullHistory` only ever grows on a press, so the press is a push. The e2e is `scripts/web-nav`.
 */
export const WEB_TAB_BACK_BEHAVIOR = "fullHistory" as const;

/** The tabs navigator's `backBehavior` on a platform (the app's shell, app/(app)/_layout.tsx); iOS has the system's tab bar and takes the router's default. */
export function tabBackBehavior(os: string): typeof TAB_BACK_BEHAVIOR | typeof WEB_TAB_BACK_BEHAVIOR | undefined {
  if (os === "android") return TAB_BACK_BEHAVIOR;
  if (os === "web") return WEB_TAB_BACK_BEHAVIOR;
  return undefined;
}

/**
 * The chats the person came from inside Chat, for Back (Android): main chat → a side chat → another → Back, Back, back to the main chat. Only
 * a move made while Chat is the tab on screen goes in: a side chat opened from another tab (a source in Mepedia, a link) has nothing before it
 * here, so Back leaves for the tab it came from. `null` is the main chat. In memory, and dropped as Chat leaves the front.
 */
const trail: (string | null)[] = [];

/** The person moved from chat `from` to chat `to` with Chat on screen. Moving back to the chat before this one is Back, not a new step. */
export function chatMoved(from: string | null, to: string | null): void {
  if (from === to) return;
  if (trail.length > 0 && trail[trail.length - 1] === to) {
    trail.pop();
    return;
  }
  trail.push(from);
}

/** The chat Back goes to, and no longer: undefined when Chat's own Back is the tabs'. */
export function takeChatBefore(): { readonly chat: string | null } | undefined {
  return trail.length === 0 ? undefined : { chat: trail.pop() as string | null };
}

export function forgetChats(): void {
  trail.length = 0;
}
