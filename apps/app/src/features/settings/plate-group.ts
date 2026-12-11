/** Whether a row's props give it a plate (an icon or its own leading picture). */
function hasPlate(props: unknown): boolean {
  const { icon, leading } = props as { icon?: unknown; leading?: unknown };
  return icon !== undefined || leading !== undefined;
}

/**
 * Whether a group is rows with no plate at all (every child one of `rowTypes`, which are `Row` and `ToggleRow`, without `icon` or `leading`): its
 * hairlines then start at the page's own edge, not after a plate that is not there. Anything else in the group (a field, a note, a wrapper)
 * keeps the plate's inset (parts.tsx `Group`).
 */
export function hasNoPlate(children: readonly { type: unknown; props: unknown }[], rowTypes: readonly unknown[]): boolean {
  return children.length > 0 && children.every((child) => rowTypes.includes(child.type) && !hasPlate(child.props));
}
