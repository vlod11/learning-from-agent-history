// The few things everybody needs to know about time.
export const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;

/** "2026-01-31", in UTC like every other date in the cards and the journal. */
export const dayOf = (when) => new Date(when).toISOString().slice(0, 10);

/** "2026-01-31T10-20-30": a moment that can be the name of a folder and still sorts by time. */
export const folderStamp = (when = new Date()) => when.toISOString().slice(0, 19).replaceAll(":", "-");
