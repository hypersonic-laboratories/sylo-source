/** What the wait for Chat needs of the shell's store: which tab is focused, and a say when that changes (zustand's store has both). */
export type TabStore = {
  getState: () => { tab: string | null };
  subscribe: (listener: (state: { tab: string | null }) => void) => () => void;
};

const GIVE_UP_MS = 3000;

/**
 * Calls `ask` once Chat is the focused tab: at once if it is, else when it becomes so, and never after three seconds. Chat opened cold mounts
 * after the navigation that asked returns, and the shell reports the tab after Chat has mounted; an ask made before then is counted at mount
 * and heard by no one.
 */
export function whenChatIsUp(shell: TabStore, ask: () => void): void {
  if (shell.getState().tab === "chat") {
    ask();
    return;
  }
  const stop = shell.subscribe((state) => {
    if (state.tab !== "chat") return;
    stop();
    clearTimeout(giveUp);
    ask();
  });
  const giveUp = setTimeout(stop, GIVE_UP_MS);
}
