// What a row that is one switch tells assistive tech and the keyboard (ToggleRow): its role, label, hint and state, and the keys
// that turn it. react-native-web presses a non-button on Enter (on key up) but not on Space, so a row with the role `switch` handles Space itself.

export interface SwitchRowFacts {
  readonly title: string;
  readonly line?: string | undefined;
  readonly value: boolean;
  readonly disabled: boolean;
  readonly busy: boolean;
}

/** The accessibility props of a row that is one switch: the row, not a switch drawn inside it, is what is announced and focused. */
export function switchRowAccess(facts: SwitchRowFacts) {
  return {
    accessibilityRole: "switch" as const,
    accessibilityLabel: facts.title,
    accessibilityHint: facts.line,
    accessibilityState: { disabled: facts.disabled || facts.busy, busy: facts.busy, checked: facts.value },
    "aria-checked": facts.value,
    "aria-busy": facts.busy,
  };
}

/** Space turns a switch (Enter already presses the row, so handling it here as well would turn it twice). Returns whether it did, after stopping the page from scrolling. */
export function turnsSwitch(event: { readonly key: string; preventDefault(): void }, turn: () => void): boolean {
  if (event.key !== " ") {
    return false;
  }
  event.preventDefault();
  turn();
  return true;
}
