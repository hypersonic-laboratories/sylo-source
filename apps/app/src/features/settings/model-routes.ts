/** Where the Model page's sheets live: the guided flow that adds or fixes a connection, and the question before one is removed. */

import type { ModelProvider } from "@sylo/protocol/client/model";
import { type Href, router } from "expo-router";

export const MODEL_PAGE = "/settings/model";

/** A provider's logo tapped: its models first, then its key. */
export const openAdd = (provider: ModelProvider): void => router.push({ pathname: "/settings/model-add", params: { provider } } as Href);

/** "Use an API key instead" (a plan that doesn't include ChatGPT's use): OpenAI's sheet at the key way, not asking how to connect again. */
export const openAddKey = (): void => router.push({ pathname: "/settings/model-add", params: { provider: "openai", way: "own" } } as Href);

/** The local model's guided sheet (Find, Model, Test), on the Mac whose Sylo lives on it. */
export const openLocal = (): void => router.push({ pathname: "/settings/model-local" } as Href);

/** Fix tapped on a connection: the same flow, at the key step (or at the models, when its model has gone); the local model's, at Find. */
export const openFix = (provider: ModelProvider): void =>
  provider === "local" ? openLocal() : router.push({ pathname: "/settings/model-add", params: { provider, fix: "1" } } as Href);

/** The "..." on a connection: its detail (Fix, the Fallback switch, Remove). */
export const openDetail = (provider: ModelProvider): void => router.push({ pathname: "/settings/model-detail", params: { provider } } as Href);

/** Remove chosen on a connection: asks first. */
export const openRemove = (provider: ModelProvider): void => router.push({ pathname: "/settings/model-remove", params: { provider } } as Href);

/** The way into the Model page, from the chat's notice. */
export const openModelPage = (): void => router.push(MODEL_PAGE as Href);
