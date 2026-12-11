// react-reconciler ships no types. Only the unit tests' headless root (./test-hook-root) uses it, and only the part declared here.
declare module "react-reconciler" {
  import type { ReactElement } from "react";

  interface Reconciler {
    createContainer(...args: unknown[]): unknown;
    updateContainerSync(element: ReactElement | null, root: unknown, parent: null, callback: null): void;
    flushSyncWork(): void;
  }
  export default function createReconciler(hostConfig: object): Reconciler;
}

declare module "react-reconciler/constants.js" {
  export const DiscreteEventPriority: number;
}
