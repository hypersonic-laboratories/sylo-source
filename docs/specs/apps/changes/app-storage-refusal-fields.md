# A storage refusal says where it came from and the limit it hit

- **PR:** #3163
- **Rules:** 18 (the sentence on what `kv` and `files` refuse with), amended in place; no new rule number, use, tool or flag

An app that catches a `SyloError` from `kv` or `files` reads, beside the message, own properties `code`, `retryAfter`, `where` and `limit`. `where` is `drive` when the person's Drive has no room and `app` when the app has used all the room it may, and is set on `drive_full` only; `limit` is the one item's limit in bytes, set on `too_large` only (a file's 10485760, a saved item's value of 16384). The message keeps its grammar exactly, `^[a-z_]+( retry_after=[1-9][0-9]{0,4})?$`, so an app that compares it keeps working. Nothing of the person's totals or of another app's use is ever set.

For app authors the error reads as:

```ts
declare class SyloError extends Error {
  readonly code: "drive_full" | "too_large" | "not_found" | "rate_limited" | "unavailable" | "invalid" | "out_of_sparks" | "model_unavailable" | "provider_unavailable" | "content_refused";
  readonly retryAfter?: number;
  readonly where?: "drive" | "app";
  readonly limit?: number;
}
```
