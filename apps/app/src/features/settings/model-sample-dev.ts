/** The sample models (./model-sample) as the Model pages reach them: in a dev build only, so none of it is in what ships. */
type Samples = typeof import("./model-sample");

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const samples = __DEV__ ? (require("./model-sample") as Samples) : undefined;

/** Stands the Model pages on `?model=`'s sample; nothing in what ships. */
export const useSampleModelRoute: Samples["useSampleModelRoute"] = samples?.useSampleModelRoute ?? (() => undefined);
export const sampleFill: Samples["sampleFill"] = samples?.sampleFill ?? (() => undefined);
export const seedSampleLink: Samples["seedSampleLink"] = samples?.seedSampleLink ?? (() => undefined);
export const sampleLocalInvoke: Samples["sampleLocalInvoke"] = samples?.sampleLocalInvoke ?? (() => undefined);
