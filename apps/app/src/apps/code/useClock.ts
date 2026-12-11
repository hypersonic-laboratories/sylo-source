import { useEffect, useState } from "react";
import { AppState } from "react-native";

/**
 * The time, read again every `every` ms, but only while `active` and the app is in front: a sidebar that is shut, a card that is not shown and a phone in a pocket
 * keep no timer and draw nothing again. It reads once as it becomes active, so what it shows is never a whole period stale.
 */
export function useClock(active: boolean, every: number, read: () => number = Date.now): number {
  const [now, setNow] = useState(read);
  const [front, setFront] = useState(AppState.currentState === "active");
  useEffect(() => {
    const sub = AppState.addEventListener("change", (next) => setFront(next === "active"));
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (!active || !front) return;
    setNow(read());
    const timer = setInterval(() => setNow(read()), every);
    return () => clearInterval(timer);
  }, [active, front, every, read]);
  return now;
}
