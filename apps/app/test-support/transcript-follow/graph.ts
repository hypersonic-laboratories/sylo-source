// Stand-ins for the parts of the app's graph that reach a navigator or a native module (the router, the expo modules, the chat column's shell geometry, the UI barrel)
export const useIsFocused = () => true;
export const useNavigation = () => ({ isFocused: () => true, addListener: () => () => {} });
export const router = { push() {}, replace() {}, back() {}, navigate() {} };
export const FINE_POINTER = false;
export const useChatMax = () => 720;
export class EventEmitter {
  addListener() {
    return { remove() {} };
  }
  removeAllListeners() {}
  emit() {}
}
export class NativeModule extends EventEmitter {}
export class SharedObject extends EventEmitter {}
export class SharedRef extends SharedObject {}
export const requireNativeModule = () => ({});
export const requireOptionalNativeModule = () => null;
export const Platform = { OS: "web" };
export class CodedError extends Error {}
export class UnavailabilityError extends Error {}
export const createPermissionHook = () => () => [null, async () => null, async () => null];
