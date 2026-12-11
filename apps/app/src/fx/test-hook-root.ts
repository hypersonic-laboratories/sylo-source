/**
 * A headless React root for the unit tests of hooks: the real reconciler with a host that draws nothing, so a hook runs its state, layout
 * effects, effects and external-store subscriptions exactly as it does in the app, in Node, without a DOM or react-native.
 *
 *   const root = hookRoot();
 *   root.render(createElement(Probe, props)); // renders and commits, effects included, before it returns
 *   root.unmount();
 *
 * Updates are synchronous (`updateContainerSync` + `flushSyncWork`), so a test reads what a hook returned right after it changes something;
 * a store change that React schedules itself is committed by `root.flush()`.
 */
// biome-ignore-all lint/style/useNamingConvention: the reconciler's host config has its own names (NotPendingTransition, $$typeof, _currentValue, ...).
import type { ReactElement } from "react";
import Reconciler from "react-reconciler";
import { DiscreteEventPriority } from "react-reconciler/constants.js";

const nothing = (): void => undefined;

/** The host config for a tree that is never drawn: no instances to keep, every host call a no-op. */
const host = {
  supportsMutation: true,
  isPrimaryRenderer: true,
  noTimeout: -1,
  createInstance: () => ({}),
  createTextInstance: () => ({}),
  appendInitialChild: nothing,
  finalizeInitialChildren: () => false,
  prepareUpdate: () => null,
  shouldSetTextContent: () => false,
  getRootHostContext: () => ({}),
  getChildHostContext: (context: unknown) => context,
  getPublicInstance: (instance: unknown) => instance,
  prepareForCommit: () => null,
  resetAfterCommit: nothing,
  preparePortalMount: nothing,
  scheduleTimeout: setTimeout,
  cancelTimeout: clearTimeout,
  getCurrentEventPriority: () => DiscreteEventPriority,
  appendChild: nothing,
  appendChildToContainer: nothing,
  removeChild: nothing,
  removeChildFromContainer: nothing,
  commitUpdate: nothing,
  commitTextUpdate: nothing,
  clearContainer: nothing,
  resetTextContent: nothing,
  insertBefore: nothing,
  insertInContainerBefore: nothing,
  hideInstance: nothing,
  unhideInstance: nothing,
  getInstanceFromNode: () => null,
  beforeActiveInstanceBlur: nothing,
  afterActiveInstanceBlur: nothing,
  prepareScopeUpdate: nothing,
  getInstanceFromScope: () => null,
  detachDeletedInstance: nothing,
  NotPendingTransition: null,
  HostTransitionContext: { $$typeof: Symbol.for("react.context"), _currentValue: null, _currentValue2: null, Provider: null, Consumer: null },
  resetFormInstance: nothing,
  requestPostPaintCallback: nothing,
  shouldAttemptEagerTransition: () => false,
  trackSchedulerEvent: nothing,
  resolveEventType: () => null,
  resolveEventTimeStamp: () => 0,
  maySuspendCommit: () => false,
  preloadInstance: () => true,
  startSuspendingCommit: nothing,
  suspendInstance: nothing,
  waitForCommitToBeReady: () => null,
  setCurrentUpdatePriority: nothing,
  getCurrentUpdatePriority: () => DiscreteEventPriority,
  resolveUpdatePriority: () => DiscreteEventPriority,
};

const renderer = Reconciler(host);

export interface HookRoot {
  /** Render `element` into the root (a second call updates it) and commit before returning. */
  render(element: ReactElement): void;
  /** Commit what React has scheduled (a store change that reached a subscribed hook). */
  flush(): void;
  /** Unmount everything: effects clean up. */
  unmount(): void;
}

export function hookRoot(): HookRoot {
  // React 19 reads this to warn about updates outside `act`; the roots here commit synchronously by design.
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  const root = renderer.createContainer({}, 1, null, false, null, "", nothing, nothing, nothing, nothing);
  const flush = (): void => renderer.flushSyncWork();
  return {
    render(element) {
      renderer.updateContainerSync(element, root, null, null);
      flush();
    },
    flush,
    unmount() {
      renderer.updateContainerSync(null, root, null, null);
      flush();
    },
  };
}
