/** An upload's file name as rule 142 writes it: no `/` or `\`, which would name another folder, and no `.` at its start, which would hide it. */
export function uploadName(file: string): string {
  return file.replace(/[/\\]/g, "-").replace(/^\./, "-");
}
