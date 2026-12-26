/** The time the screens read "Today" and "Yesterday" by: the moment they were drawn, and again when the day turns under them or the app comes back on another. */
import { useEffect, useState } from "react";
import { AppState } from "react-native";

const midnightAfter = (ms: number): number => {
  const next = new Date(ms);
  next.setHours(24, 0, 1, 0);
  return next.getTime();
};

export function useDayNow(read: () => number = Date.now): number {
  const [now, setNow] = useState(read);
  useEffect(() => {
    const turn = () => {
      const at = read();
      setNow((was) => (new Date(was).toDateString() === new Date(at).toDateString() ? was : at));
    };
    const timer = setTimeout(turn, midnightAfter(now) - read());
    const watching = AppState.addEventListener("change", (state) => {
      if (state === "active") turn();
    });
    return () => {
      clearTimeout(timer);
      watching.remove();
    };
  }, [now, read]);
  return now;
}
