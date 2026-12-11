/**
 * Stand-in for zod's `locales` namespace in the web build (metro.config.js aliases to it on the web alone).
 *
 * zod re-exports all 60 translations (from its core and its classic entry) of its error messages as `z.locales` (285 KB of the web build's first download); the app sets none and
 * reads none: its messages are English, which zod's entry loads by itself from `locales/en.js`. The phones keep the real module.
 */
export {};
