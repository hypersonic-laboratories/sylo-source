import { t } from "@lingui/core/macro";

/** "Priya", "Priya and Sam", "Priya, Sam and Ana". */
export function nameList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  const head = names.slice(0, -1).join(", ");
  const last = names[names.length - 1];
  return t`${head} and ${last}`;
}
