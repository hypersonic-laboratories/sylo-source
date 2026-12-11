import { numberedLabels } from "@sylo/protocol/connectors/record";

/**
 * `views` with the label of accounts that share one numbered (` #1`, ` #2`, in the order they were connected), as your Sylo names them in an error
 * and an approval card does (connectors spec, rule 11).
 */
export function named<T extends { readonly id: string; readonly provider: string; readonly label: string; readonly connectedAt: number }>(
  views: readonly T[],
): T[] {
  const labels = numberedLabels(views.map(({ id, provider, label, connectedAt }) => ({ connection: id, provider, label, connectedAt })));
  return views.map((view) => ({ ...view, label: labels.get(view.id) ?? view.label }));
}
