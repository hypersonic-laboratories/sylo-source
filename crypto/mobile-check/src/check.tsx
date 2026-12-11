import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { type Report, runFlow, runVectors } from "./checks.ts";
import { runKeys } from "./keys.ts";

type Part = Report | Error;

/** What the checks found, as one line CI reads from the device's log. */
function summary(vectors: Part, flow: Part, keys: Part): string {
  // One line: the device's log, where CI reads it, keeps no line break inside an entry.
  const part = (report: Part) => (report instanceof Error ? { error: report.message.replace(/\s+/g, " ") } : report);
  return `sylo-crypto-check ${JSON.stringify({ vectors: part(vectors), flow: part(flow), keys: part(keys) })}`;
}

function failure(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function attempt(run: () => Report): Part {
  try {
    return run();
  } catch (error) {
    return failure(error);
  }
}

/** Runs the checks once the first frame is up, shows the line and logs it. */
export function Check() {
  const [line, setLine] = useState("running");
  useEffect(() => {
    const timer = setTimeout(() => {
      const vectors = attempt(runVectors);
      const flow = attempt(runFlow);
      runKeys().then(
        (keys) => report(summary(vectors, flow, keys)),
        (error: unknown) => report(summary(vectors, flow, failure(error))),
      );
    }, 0);
    const report = (found: string) => {
      // At error level: release builds on iOS keep nothing lower in the device's log, where CI reads the result.
      // biome-ignore lint/suspicious/noConsole: CI reads the result from the device's log.
      console.error(found);
      setLine(found);
    };
    return () => clearTimeout(timer);
  }, []);
  return (
    <View style={{ flex: 1, justifyContent: "center", padding: 16 }}>
      <Text selectable={true}>{line}</Text>
    </View>
  );
}
