/** How many of `ids` are kept notes: primary-key lookups in chunks, each row read once. */
export function keptNoteIds(sql: SqlStorage, ids: readonly number[]): number {
  const unique = [...new Set(ids)];
  let kept = 0;
  for (let from = 0; from < unique.length; from += 50) {
    const chunk = unique.slice(from, from + 50);
    kept += Number(sql.exec(`SELECT count(*) AS n FROM notes WHERE gone IS NULL AND id IN (${chunk.map(() => "?").join(",")})`, ...chunk).one().n);
  }
  return kept;
}
