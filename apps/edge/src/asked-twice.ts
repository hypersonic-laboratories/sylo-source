// The check of who asked can fail to answer (a timeout, no model), which is not a no. A command that waits on it asks once more before it tells the model,
// so the model is never told to run the command again, and a retry is never a second sentence in the reply ("took two goes").
import type { AskedAnswer } from "@sylo/cli/context";

export async function askedTwice(ask: () => Promise<AskedAnswer>): Promise<{ readonly answer: AskedAnswer; readonly retried: boolean }> {
  const first = await ask();
  if (first !== "unchecked") {
    return { answer: first, retried: false };
  }
  return { answer: await ask(), retried: true };
}
