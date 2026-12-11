import type { ReactNode } from "react";

import { desk } from "./sylonav/desk";

/** Where Back, Forward and the sidebar's button start in the Mac window's title row (./TitleRow.web.tsx). */
export const STEPS_LEFT = desk.rail + 4;
export const BODY_RADIUS = 12;

/** The desktop window's title row is a Mac window's (./TitleRow.web.tsx): nothing elsewhere. */
export function TitleRow(_props: { start: number; end: number; ownedByPage: boolean }) {
  return null;
}

export function InTitleRow(_props: { left: number; right: number; children: ReactNode }) {
  return null;
}

export function TitleRowEnd(_props: { children: ReactNode }) {
  return null;
}
