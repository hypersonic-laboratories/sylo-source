/** The keys that press a sealed Emergency Kit envelope on the web, as they press any button: Enter and Space (`" "`, or `Spacebar` in an old browser). */
export function opensEnvelope(key: string): boolean {
  return key === "Enter" || key === " " || key === "Spacebar";
}
