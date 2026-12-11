import { NativeModules } from "react-native";

/** Where this JavaScript came from: the bridge's SourceCode constants hold it (an object with getConstants under the new architecture). */
export function bundleUrl(): string | null {
  const source = NativeModules.SourceCode;
  const url: unknown = source?.getConstants?.().scriptURL ?? source?.scriptURL;
  return typeof url === "string" ? url : null;
}
