/** The clocks the scan runs at (`?at=`). */
/** Today, three days on, nine days on, and a day of the next year, at ten in the morning, as `?at=` reads them. */
export function clocksFrom(today: string): string[] {
  const day = new Date(`${today}T10:00:00Z`);
  const iso = (d: Date) => `${d.toISOString().slice(0, 10)}T10:00`;
  const plus = (days: number) => iso(new Date(day.getTime() + days * 86_400_000));
  return [iso(day), plus(3), plus(9), `${day.getUTCFullYear() + 1}-03-15T10:00`];
}
