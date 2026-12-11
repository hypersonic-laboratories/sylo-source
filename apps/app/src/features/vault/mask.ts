/** A username as the Vault's screens show it, in a file of its own so what plans against the masks needs nothing else. */

/** "yara@outlook.com" → "y···@outlook.com"; a username keeps its first and last letters ("yhaddad" → "y···d"). */
export function maskAccount(account: string): string {
  const a = account.trim();
  const at = a.indexOf("@");
  if (at > 0) return `${a[0]}···${a.slice(at)}`;
  if (a.length <= 2) return `${a[0] ?? ""}···`;
  return `${a[0]}···${a[a.length - 1]}`;
}
