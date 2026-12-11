/** The `paths` under `on.push` in a workflow, read as text: each `- <path>` line after `paths:` until the indentation drops. */
export function pushPaths(workflow: string): string[] {
  const lines = workflow.split("\n");
  const start = lines.findIndex((line) => /^ {4}paths:\s*$/.test(line));
  if (start === -1) {
    throw new Error("no push paths");
  }
  const paths: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\s*#/.test(line)) {
      continue;
    }
    const [, item] = line.match(/^ {6}- (\S+)\s*$/) ?? [];
    if (item === undefined) {
      break;
    }
    paths.push(item);
  }
  return paths;
}
