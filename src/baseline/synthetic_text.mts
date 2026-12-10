/** Name-based synthetic text shared by every `baseline draft` target. */

/** A day of the month from a 1-based row number, as two digits. */
export const syntheticDay = (row: number) =>
  String(((row - 1) % 28) + 1).padStart(2, "0");

/** Text for columns whose names say what they hold, or undefined. */
export const namedSyntheticText = (
  table: string,
  column: string,
  row: number,
): string | undefined => {
  const name = column.toLowerCase();
  if (name.includes("email")) return `user${row}@example.test`;
  if (/(?:^|_)(?:url|website|link|href)(?:$|_)/u.test(name))
    return `https://example.test/${encodeURIComponent(table)}/${row}`;
  if (name.includes("phone"))
    return `+1-555-0100-${String(row).padStart(3, "0")}`;
  return undefined;
};
