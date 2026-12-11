/**
 * The words of the Journal's header, which are Mepedia's (its growth screen's `periodAt`) read over the Journal's days: "Today" and "Wed, Nov 11", "This week" and
 * "Nov 9 - 15", "November" and "2026". A Journal day is `YYYY-MM-DD` on the person's calendar; Mepedia's words are read from a moment on this device's calendar, so
 * the day is taken as noon of that date here, which no zone moves to another date.
 */
import { type Period, periodAt } from "../../../mepedia/growth/periods";
import type { Range } from "./span";

const noonOf = (day: string): number => new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), 12).getTime();

export const periodWords = (range: Range, day: string, today: string): Period => periodAt(range, noonOf(day), noonOf(today));
