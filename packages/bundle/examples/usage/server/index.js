// The action Sylo reads in chat: the same picked fields the screen draws, from HyperRouter on the person's Mac.
const PICK = [
  "profiles[].name",
  "profiles[].plan",
  "profiles[].state",
  "profiles[].enabled",
  "profiles[].usage_5h_percent",
  "profiles[].usage_5h_resets_at",
  "profiles[].usage_7d_percent",
  "profiles[].usage_7d_resets_at",
];

export async function read(_args, sylo) {
  const reply = await sylo.call("host.fetch", { url: "http://127.0.0.1:4317/api/profiles", pick: PICK });
  return reply && reply.status === 200 ? reply.body : { error: "HyperRouter did not answer", status: reply ? reply.status : 0 };
}
