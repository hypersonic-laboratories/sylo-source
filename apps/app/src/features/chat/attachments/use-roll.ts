/** The photo roll's two reads for the sheet: the permission and the newest photos, each as they arrive. Opening the sheet asks the system for nothing; `allow` does, when the person chooses it. */
import { useCallback, useEffect, useState } from "react";

import { roll } from "./pick";
import type { RecentPhoto } from "./pick-types";
import { allowRoll, type PhotoAccess, readRoll } from "./roll";

/** Null until read. The photos of the last open stay while the next open lists them again, so the roll does not blink. */
export function useRoll(open: boolean): { access: PhotoAccess | null; photos: RecentPhoto[] | null; asks: number; allow: () => void } {
  const [access, setAccess] = useState<PhotoAccess | null>(null);
  // counts the system questions answered: the app is paused behind one, and a sheet in a Modal comes back from that needing a fresh draw
  const [asks, setAsks] = useState(0);
  const [photos, setPhotos] = useState<RecentPhoto[] | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    readRoll(roll).then((read) => {
      if (!alive) return;
      setAccess(read.access);
      setPhotos(read.photos);
    });
    return () => {
      alive = false;
    };
  }, [open]);

  const allow = useCallback(() => {
    allowRoll(roll).then((read) => {
      setAsks((n) => n + 1);
      setAccess(read.access);
      setPhotos(read.photos);
    });
  }, []);

  return { access, photos, asks, allow };
}
