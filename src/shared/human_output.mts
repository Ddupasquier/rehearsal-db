/** Purpose: Keep human-facing Rehearsal counts and printed commands consistent. */

export const formatCount = (
  count: number,
  singular: string,
  plural: string = `${singular}s`,
): string => `${count} ${count === 1 ? singular : plural}`;

/** Quote one argument of a printed shell command only when it needs quoting. */
export const shellArgument = (value: string): string =>
  /^[\w./-]+$/u.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
