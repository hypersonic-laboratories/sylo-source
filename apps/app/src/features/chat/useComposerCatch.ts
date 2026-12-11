// A phone's keyboard is its own and a dictation tool is a desktop thing: nothing to catch. Web twin: ./useComposerCatch.web.ts.
export function useComposerCatch(_: { field: { current: unknown }; getDraft: () => string; setDraft: (text: string) => void; ready: boolean }): void {}
