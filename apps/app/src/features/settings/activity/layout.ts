import { BLOCK_AIR } from "../page-air";

/**
 * The block of a page's loading placeholder, kept apart from the screens so a test can hold it (a page with nothing to show is ../PageNote). It takes
 * the whole column: its bones are percent widths, and a percent of a block that hugs its content is nothing, which drew the skeleton 0 px wide.
 */
export const LOADING_BLOCK = { marginTop: BLOCK_AIR, marginHorizontal: 16, alignItems: "stretch" } as const;
