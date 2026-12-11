/**
 * The Activity screen's two column blocks, kept apart from the screen so a test can hold them. A note (a message and Try again) hugs the left and
 * takes the width of its words. The loading placeholder must instead take the whole column: its bones are percent widths, and a percent of a
 * block that hugs its content is nothing, which drew the skeleton 0 px wide.
 */
export const NOTE_BLOCK = { marginHorizontal: 16, gap: 10, alignItems: "flex-start" } as const;
export const LOADING_BLOCK = { marginHorizontal: 16, alignItems: "stretch" } as const;
