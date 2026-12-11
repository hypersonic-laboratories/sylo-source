/** Choosing another look in Customize greets: what the page remembers between renders, and the one rule that moves it. */
export type SwitchGreeting = { seen: string; switched: boolean };

/**
 * The state after rendering with `character`. A different character than the last one seen is a switch, and asks the (freshly mounted) creature to greet,
 * unless Reduce Motion is on, which shows stills. The same character leaves the state as it is (the very same object, so React has nothing to re-render).
 */
export function afterRender(prev: SwitchGreeting, character: string, reduced: boolean): SwitchGreeting {
  return character === prev.seen ? prev : { seen: character, switched: !reduced };
}
