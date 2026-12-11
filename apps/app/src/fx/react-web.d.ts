// react-dom and react-native-web ship no types here. The render tests (./ListMarker.render.test.ts, ../nav/tab-header-ios.render.test.ts) and the web's layout
// reads (./afterLayout.web.ts) use them, and only the parts declared here.
declare module "react-dom" {
  export function flushSync<R>(fn: () => R): R;
}

declare module "react-dom/server" {
  import type { ReactElement } from "react";

  export function renderToStaticMarkup(element: ReactElement): string;
}

declare module "react-native-web" {
  import type { ComponentType, ReactElement } from "react";

  export const Text: ComponentType<Record<string, unknown>>;
  export const View: ComponentType<Record<string, unknown>>;
  export const ScrollView: ComponentType<Record<string, unknown>>;
  export const FlatList: ComponentType<Record<string, unknown>>;
  export const Pressable: ComponentType<Record<string, unknown>>;
  export const StyleSheet: { flatten(style: unknown): Record<string, unknown> };
  export const Platform: { OS: string; select(spec: Record<string, unknown>): unknown };
  export const AppRegistry: {
    registerComponent(key: string, provider: () => ComponentType): void;
    /** The element to render and, once it has been, the `<style>` element holding the atomic CSS its classes name. */
    getApplication(key: string, params: Record<string, unknown>): { element: ReactElement; getStyleElement(): ReactElement };
  };
}
