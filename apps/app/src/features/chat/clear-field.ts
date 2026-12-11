import type { TextInputInstance } from "@/ui/rn-refs";

/** Empties the field. The phone builds use `clear-field.android.ts`, whose native command a clear of this field must never be stale on. */
export function clearField(node: TextInputInstance): void {
  node.clear();
}
