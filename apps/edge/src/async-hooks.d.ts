// The part of `node:async_hooks` the Worker uses (`account-spend.ts`): Workers provide it with `nodejs_compat`, and this project holds no Node types.
declare module "node:async_hooks" {
  export class AsyncLocalStorage<T> {
    run<R>(store: T, callback: () => R): R;
    getStore(): T | undefined;
  }
}
