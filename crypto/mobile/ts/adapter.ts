// @sylo/crypto's surface over the core's native instances: the class uniffi-bindgen-react-native generates for the Rust `Instance`, taken as
// a `NativeInstance`. Nothing here touches React Native, so it runs in Node's tests as on the phone.

import { type InstanceOptions, type NativeInstance, SyloCrypto } from "@sylo/crypto";

/** What the generated class for the Rust `Instance` (crypto/mobile/src/lib.rs) gives: its calls, the card's send among them, which runs off
 * the JavaScript thread, the import of an export file it reads by its path, and the destructor every generated object has, which drops the Rust object at once rather than when the garbage
 * collector gets to it. */
export interface GeneratedInstance {
  call(request: Uint8Array): { readonly status: number; readonly output: Uint8Array };
  cardPay(request: Uint8Array): Promise<{ readonly status: number; readonly output: Uint8Array }>;
  importLogins(path: string, request: Uint8Array): { readonly status: number; readonly output: Uint8Array };
  end(): void;
  uniffiDestroy(): void;
}

/** A generated instance as a `NativeInstance`: ending it drops everything it held, then the Rust object itself. */
export function nativeInstance(instance: GeneratedInstance): NativeInstance {
  return {
    call: (request) => instance.call(request),
    cardPay: (request) => instance.cardPay(request),
    importLogins: (path, request) => instance.importLogins(path, request),
    end: () => {
      try {
        instance.end();
      } finally {
        instance.uniffiDestroy();
      }
    },
  };
}

/** A new `SyloCrypto` over a native instance `make` makes, serving one environment: what `createSyloCrypto` gives on a phone. */
export function overNative(make: () => GeneratedInstance, options: InstanceOptions): SyloCrypto {
  return SyloCrypto.fromNative(() => nativeInstance(make()), options);
}
