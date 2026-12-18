import { readFileSync } from "node:fs";
import { join } from "node:path";

// The licence files the public copy carries and this repository never does: AGPL-3.0 for the whole copy, MIT for the one piece others build on,
// and how to contribute under the contributor licence agreement (public/CLA.md), so the code can still be licensed under other terms.

export const COPYRIGHT_HOLDER = "Hypersonic Laboratories";

// The Hub app SDK: the bundle standard an app, a skill or a soul is built against (its layout, checker and app API). The `sylo` command line stays
// AGPL: it depends on AGPL packages, so an MIT label on it would not free what others build on it.
export const MIT_PACKAGES: readonly string[] = ["packages/bundle"];

// The official GNU text of the AGPL-3.0, already kept here for the Hub's mirror.
export const AGPL_TEXT_PATH = "apps/hub/mirror/LICENSE";

export function mitLicence(year: number): string {
  return `MIT License

Copyright (c) ${year} ${COPYRIGHT_HOLDER}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;
}

export function notice(year: number, packages: readonly string[] = MIT_PACKAGES): string {
  const mit = packages.map((dir) => `- \`${dir}\`: MIT (\`${dir}/LICENSE\`)`).join("\n");
  const [parts, them] = packages.length === 1 ? ["This part is", "it"] : ["These parts are", "them"];
  return `Sylo
Copyright (c) ${year} ${COPYRIGHT_HOLDER}

Sylo is licensed under the GNU Affero General Public License v3.0 (AGPL-3.0); the full text is in LICENSE.

${parts} licensed under the MIT License instead, so what others build on ${them} isn't bound by the AGPL:

${mit}

Third-party code keeps its own licence, named in the folder that holds it.

The name Sylo, the Sylo logo, the hedgehog character and the pictures, clips and sounds that show them are not under either licence: they
stand for the product ${COPYRIGHT_HOLDER} makes. Run and change the code as its licence allows, and give what you offer to others a name and
a look of its own. Other companies' names and logos here (the services your Sylo connects to among them) are their owners', shown only to
name those services.
`;
}

export function contributing(packages: readonly string[] = MIT_PACKAGES): string {
  const names = packages.map((dir) => `\`${dir}\``);
  // Reads "a", "a and b" or "a, b and c", however long the list.
  const mit = [names.slice(0, -1).join(", "), ...names.slice(-1)].filter((part) => part !== "").join(" and ");
  return `# Contributing

Thank you for helping. Before we take your first change, you agree to the Sylo Contributor License Agreement ([\`CLA.md\`](CLA.md)), once.

## Why there is a CLA

Sylo is licensed under AGPL-3.0, and ${mit} under MIT (see NOTICE). The CLA lets ${COPYRIGHT_HOLDER} also license your contribution under
other terms. You keep the copyright in your work.

## How you agree

The pull request form has a box for it: tick it when you open your first pull request. It covers that pull request and the ones after it, until
the agreement's text changes. If a pull request holds commits by someone else, they agree too, with the same sentence in a comment on it.

## How a change lands

This repository's \`main\` is written from the tree the maintainers work in, so a pull request is never merged here with GitHub's button. A
maintainer reads it and brings the change into that tree, and it arrives here with the next update of \`main\`. Your pull request is then closed
with a note saying so.

Run \`pnpm check\` before you open a pull request. For a security problem, don't open one: [\`SECURITY.md\`](SECURITY.md) says how to report it
privately.
`;
}

// Every file the copy adds, by its path in the copy. The AGPL text is read from this repository so the copy carries the official text byte for byte.
export function licenceFiles(repoRoot: string, year: number): Map<string, Uint8Array> {
  const encode = (text: string) => new TextEncoder().encode(text);
  const files = new Map<string, Uint8Array>([
    ["LICENSE", readFileSync(join(repoRoot, AGPL_TEXT_PATH))],
    ["NOTICE", encode(notice(year))],
    ["CONTRIBUTING.md", encode(contributing())],
  ]);
  for (const dir of MIT_PACKAGES) {
    files.set(`${dir}/LICENSE`, encode(mitLicence(year)));
  }
  return files;
}

interface Manifest {
  readonly name?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}

// Workspace packages an MIT package depends on that are not MIT themselves: the AGPL would reach what others build on through them.
export function mitImportsOfAgpl(readPackageJson: (dir: string) => string, packages: readonly string[] = MIT_PACKAGES): string[] {
  const manifests = packages.map((dir) => [dir, JSON.parse(readPackageJson(dir)) as Manifest] as const);
  const mitNames = new Set(manifests.map(([, manifest]) => manifest.name));
  return manifests.flatMap(([dir, manifest]) =>
    Object.entries({ ...manifest.dependencies, ...manifest.peerDependencies })
      .filter(([name, version]) => version.startsWith("workspace:") && !mitNames.has(name))
      .map(([name]) => `${dir} depends on ${name}, which is AGPL-3.0`),
  );
}
