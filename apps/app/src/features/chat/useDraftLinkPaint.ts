// A phone's field keeps its words plain: its native input draws no styled spans without becoming a controlled field (./use-field-text.ts says why it is not).
// Web twin: ./useDraftLinkPaint.web.ts.
import type { Draft } from "./draft";

export function useDraftLinkPaint(_: { field: { current: unknown }; draft: Draft; linkColor: string }): void {}
