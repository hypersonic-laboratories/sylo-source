// biome-ignore-all lint: a stand-in server copied from hf-stack, not product code
// biome-ignore-all format: a test rig file, laid out as written
// biome-ignore-all assist: a stand-in server copied from hf-stack, not product code
// prints N free loopback ports, one per line: node free-ports.mjs <n>
import net from "node:net";
const n = Number(process.argv[2] || 1); const servers = []; const ports = [];
for (let i = 0; i < n; i++) {
  await new Promise((ok) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { ports.push(s.address().port); servers.push(s); ok(); }); });
}
console.log(ports.join("\n")); servers.forEach((s) => s.close());
