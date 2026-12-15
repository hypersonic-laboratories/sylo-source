// The image's health check (the Dockerfile's HEALTHCHECK): the backend and the edge answer their health on loopback, and the front door serves
// a certificate that hasn't expired, as Caddy keeps serving an expired one when its renewals fail and every client then refuses it.
import { request } from "node:http";
import { connect } from "node:tls";
import { PORTS } from "./layout.ts";

function healthOf(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const asked = request({ host: "127.0.0.1", port, path: "/health", timeout: 3_000 }, (answer) => {
      answer.resume();
      resolve(answer.statusCode === 200);
    });
    asked.once("error", () => resolve(false));
    asked.once("timeout", () => asked.destroy(new Error("timed out")));
    asked.end();
  });
}

/** The front door's certificate's end, read off a handshake on loopback (the front door's default name answers one with none). */
function certificateEnd(): Promise<number | undefined> {
  return new Promise((resolve) => {
    // Only the certificate's dates are read here; whether a client trusts it is the client's to check.
    const socket = connect({ host: "127.0.0.1", port: PORTS.https, rejectUnauthorized: false, timeout: 3_000 }, () => {
      const end = Date.parse(socket.getPeerCertificate().valid_to ?? "");
      socket.end();
      resolve(Number.isNaN(end) ? undefined : end);
    });
    socket.once("error", () => resolve(undefined));
    socket.once("timeout", () => {
      socket.destroy();
      resolve(undefined);
    });
  });
}

const [backend, edge, end] = await Promise.all([healthOf(PORTS.backend), healthOf(PORTS.edge), certificateEnd()]);
const problems = [
  ...(backend ? [] : ["backend"]),
  ...(edge ? [] : ["edge"]),
  // No certificate yet is a server still getting its first one, which the start period covers; an expired one is no answer anyone takes.
  ...(end !== undefined && end < Date.now() ? ["certificate expired"] : []),
];
if (problems.length > 0) {
  process.stdout.write(`unhealthy: ${problems.join(", ")}\n`);
}
process.exitCode = problems.length === 0 ? 0 : 1;
