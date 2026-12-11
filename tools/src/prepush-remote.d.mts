export function buildSpec(job: {
  source: string;
  target: { host: string; heavy: number; workers: number };
  slot: number;
  base: string;
  steps: string;
  full: boolean;
  wasabiBase: string;
}): {
  kind: "cpu";
  host: string;
  outputs: string[];
  argv: string[];
  [field: string]: unknown;
};
export function parseReport(text: string): Map<string, { rc: number; secs: number; log: string }>;
