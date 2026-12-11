/**
 * The sample build's folders and which sample items sit in them (./mock.ts places them). Apart from mock.ts, which reads sample pictures a test cannot load.
 */
import type { DriveFolder } from "./drive-tree";

/** The sample folders and which sample items sit in them: Trips (Montreal 2026, Lisbon ideas), Home (Bills), Maya’s passport, Pepper; the rest stay at the top. */
const SAMPLE_FOLDER_LIST: readonly { id: string; name: string; parent?: string }[] = [
  { id: "d-trips", name: "Trips" },
  { id: "d-montreal", name: "Montreal 2026", parent: "d-trips" },
  { id: "d-lisbon", name: "Lisbon ideas", parent: "d-trips" },
  { id: "d-home", name: "Home" },
  { id: "d-bills", name: "Bills", parent: "d-home" },
  { id: "d-passport", name: "Maya’s passport" },
  { id: "d-pepper", name: "Pepper" },
];
const SAMPLE_PLACES: Readonly<Record<string, string>> = {
  "montreal-receipts": "d-montreal",
  "porter-k7q2": "d-montreal",
  "porter-k7q9": "d-montreal",
  "hotel-4471": "d-montreal",
  "reimbursement-form": "d-montreal",
  "email-priya": "d-montreal",
  "letter-faucet": "d-home",
  "northside-180": "d-home",
  "hydro-september": "d-bills",
  "clearly-96": "d-bills",
  "passport-form": "d-passport",
  "passport-fee": "d-passport",
};
export const folderOfSample = (id: string): string | undefined =>
  SAMPLE_PLACES[id] ?? (id.startsWith("doc-pic") ? "d-lisbon" : id.startsWith("photo-") ? "d-pepper" : undefined);

/** The sample build's folders (none for the empty and pages sets). */
export function buildSampleFolders(set: "default" | "empty" | "pages" = "default"): DriveFolder[] {
  if (set !== "default") return [];
  const at = new Date(2026, 8, 1).getTime();
  return SAMPLE_FOLDER_LIST.map((f, n) => ({ ...f, at: at + n * 1000, changed: at + n * 1000 }));
}
