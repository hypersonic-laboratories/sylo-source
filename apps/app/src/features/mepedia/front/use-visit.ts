import { usePathname } from "expo-router";
import { useEffect, useState } from "react";

import { leaveVisit, noteVisit } from "./visit";

/** The number of the visit the tab is in; it changes when the tab is left and entered again, never within the tab. */
export function useVisit(): number {
  const path = usePathname();
  const [visit, setVisit] = useState(() => noteVisit(path));
  useEffect(() => setVisit(noteVisit(path)), [path]);
  useEffect(() => leaveVisit, []);
  return visit;
}
