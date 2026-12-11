// node tools/store-listing/check.mjs [listing.json]: exits 1 and names each problem when listing.json would be refused by a store or breaks a copy rule.
import { loadListing, problems } from "./lib.mjs";

const p = problems(loadListing(process.argv[2] || undefined));
if (p.length) {
  console.error(`listing.json:\n- ${p.join("\n- ")}`);
  process.exit(1);
}
console.log("listing.json ok");
