// Small helpers for the sentences this skill prints.

/** "1 session", "4 sessions". */
export const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

export const thousands = (value) => value.toLocaleString("en");

/** The start of a long list. What is left out is always counted: "a, b, c and 4 more". */
export function shorten(list, most, glue = ", ") {
  const shown = list.slice(0, most).join(glue);
  return list.length > most ? `${shown} and ${list.length - most} more` : shown;
}
