/** The GPU graph's page on the web and desktop: the same component, fetched when the graph is first opened so the app's first load stays small. */
import { type ComponentProps, lazy, Suspense } from "react";

const Inner = lazy(() => import("./GpuGraph.dom"));

export function GpuDom(props: ComponentProps<typeof Inner>) {
  return (
    <Suspense fallback={null}>
      <Inner {...props} />
    </Suspense>
  );
}
