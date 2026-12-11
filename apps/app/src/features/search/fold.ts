/** Lower case, accents off: the form both sides of a search are compared in (the same length as the input for Latin text). */
export function fold(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}
