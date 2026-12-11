// One table of words for the codes the Macs and the remote computers answer an op with, keyed by the code alone. What a code means does not change with
// the namespace that reads it, so every namespace routes here, and the edge writes the same words into its op rows: the table itself lives in
// `@sylo/protocol/work-ledger` beside the rows, and this file is the one way the commands read it. The words describe the fact (what did not happen, what
// the person can do), never a cause the host did not report. A version or "needs an update" line is only ever said when the host itself reports a version.
// biome-ignore lint/performance/noBarrelFile: the commands' one entry to the shared table, not a convenience barrel over a package
export { OP_CODES, OP_WORDS, type OpWords, type OpWordsCode, type OpWordsCode as OpCode, opWords } from "@sylo/protocol/work-ledger";
