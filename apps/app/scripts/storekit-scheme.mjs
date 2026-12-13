// Attaches the local StoreKit configuration (storekit/Sylo.storekit) to the Run action of the iOS scheme `expo prebuild` generates, as Xcode's
// Edit Scheme > Run > Options > StoreKit Configuration does by hand. A local run on a Mac then buys the file's products, which Xcode signs itself
// and a backend refuses. Prebuild writes the scheme afresh each time, so run this after it: `node scripts/storekit-scheme.mjs`.
// It never reaches a store build: ios/ is generated and never committed, and no plugin, build profile or build script runs this.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const APP = fileURLToPath(new URL("..", import.meta.url));
export const STOREKIT_FILE = join(APP, "storekit", "Sylo.storekit");

const LAUNCH = /(<LaunchAction\b[^>]*>)([\s\S]*?)(\n([ \t]*)<\/LaunchAction>)/;
const REFERENCE = /\n[ \t]*<StoreKitConfigurationFileReference\b[\s\S]*?<\/StoreKitConfigurationFileReference>/g;

/** Xcode reads a scheme's StoreKit file relative to the .xcodeproj folder the scheme is shared in (`../Runner/Configuration.storekit`). */
export function storeKitIdentifier(xcodeproj, file = STOREKIT_FILE) {
  return relative(xcodeproj, file).replaceAll("\\", "/");
}

const xmlAttribute = (value) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

/** The scheme with its Run action naming `identifier` as its StoreKit configuration, in place of any it named before; nothing else changes. */
export function withStoreKit(scheme, identifier) {
  const launch = scheme.match(LAUNCH);
  if (!launch) {
    throw new Error("storekit-scheme: the scheme has no Run action (LaunchAction) to attach the StoreKit file to");
  }
  const [whole, open, body, close, indent] = launch;
  // Xcode indents each level by three spaces, and an element's attributes by three more.
  const child = `${indent}   `;
  const reference = `\n${child}<StoreKitConfigurationFileReference\n${child}   identifier = "${xmlAttribute(identifier)}">\n${child}</StoreKitConfigurationFileReference>`;
  return `${scheme.slice(0, launch.index)}${open}${body.replace(REFERENCE, "")}${reference}${close}${scheme.slice(launch.index + whole.length)}`;
}

/** Every shared scheme of every project prebuild wrote into `ios`, with the .xcodeproj folder each belongs to. */
export function schemesIn(ios) {
  const found = [];
  for (const project of readdirSync(ios).filter((name) => name.endsWith(".xcodeproj"))) {
    const schemes = join(ios, project, "xcshareddata", "xcschemes");
    if (existsSync(schemes)) {
      for (const scheme of readdirSync(schemes).filter((name) => name.endsWith(".xcscheme"))) {
        found.push({ xcodeproj: join(ios, project), scheme: join(schemes, scheme) });
      }
    }
  }
  return found;
}

if (import.meta.main) {
  const ios = join(APP, "ios");
  const schemes = existsSync(ios) ? schemesIn(ios) : [];
  if (schemes.length === 0) {
    process.stderr.write("storekit-scheme: no iOS scheme under ios/: run `npx expo prebuild --platform ios` first\n");
    process.exitCode = 1;
  }
  for (const { xcodeproj, scheme } of schemes) {
    writeFileSync(scheme, withStoreKit(readFileSync(scheme, "utf8"), storeKitIdentifier(xcodeproj)));
    process.stdout.write(`storekit-scheme: ${relative(APP, scheme)} runs with ${storeKitIdentifier(xcodeproj)}\n`);
  }
}
