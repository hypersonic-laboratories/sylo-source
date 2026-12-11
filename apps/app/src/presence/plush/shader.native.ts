/**
 * The plush shader (SkSL, on the GPU): one pass per part per frame, reading the part's baked form
 * (field.native.ts) and the pose. The bots draw one part (their body); the animals draw a dozen (body,
 * head, ears, belly, muzzle, arms, a hedgehog's rows of spines…), all under the same light.
 *
 *   1. The turn: the part is a relief, not a flat cut-out. For each pixel it finds the surface point
 *      seen there (a few fixed-point steps through the height field along the view), so a turned body
 *      shows its side and its outline moves the way a solid's does.
 *   2. The light: the normal there, rotated with the body, under a key light from the top left (wrapped
 *      round, as cloth takes light), a sky fill from above, the form's own occlusion where it dips, and
 *      a back light that rims the silhouette.
 *   3. The pile: fine fibres combed down the body and out with its curve (anisotropic noise along the
 *      comb), in loose clumps, lit strand by strand; at the outline the fibres reach past it, each its
 *      own length, so the edge is a fringe and two colours meet as fur, never as a line. `spiky` combs
 *      them straight out instead and colours them root to tip (a hedgehog's spines).
 *
 * Colour is lit in linear light and returned premultiplied. Uniforms in the order of `uniforms()`.
 */
import { Skia } from "@shopify/react-native-skia";

const SKSL = `
uniform shader form;      // normals.rgb = (nx, ny, height)
uniform shader dist;      // r = signed distance / sdPad
uniform float3 box;       // the textures' square: x0, y0, texels per unit
uniform float sdPad;      // the signed distance's range (± units)
uniform float2 view;      // where the front moves on screen as the body turns (sin yaw, sin pitch)
uniform float2 turn;      // yaw, pitch (radians)
uniform float zmax;       // the top's height, units
uniform float3 base;      // colour, sRGB
uniform float fur;        // fringe length, units (0: a clean edge)
uniform float pile;       // 0–1: how much the fibres show on the surface
uniform float px;         // pixels per unit (anti-aliasing the clean edge)
uniform float glow;       // back light strength
uniform float dim;        // 0–1: asleep / offline (lower light, less colour)
uniform float fscale;     // the fibres' scale: units → fibre space (1 for a 100-unit body)
uniform float spiky;      // 0 combed plush, 1 spines (straight out, root to tip)
uniform float3 tipc;      // the spines' tips, sRGB
uniform float4 ring;      // the spines' centre and the radii where root turns to tip
uniform float opacity;

float2 T(float2 u) { return (u - box.xy) * box.z; }
half4 F(float2 u) { return form.eval(T(u)); }
float D(float2 u) { return (dist.eval(T(u)).r * 2.0 - 1.0) * sdPad; }

float hash(float2 p) { return fract(sin(dot(p, float2(127.1, 311.7))) * 43758.5453); }
float vnoise(float2 p) {
  float2 i = floor(p); float2 f = fract(p); float2 w = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + float2(1.0, 0.0)), w.x), mix(hash(i + float2(0.0, 1.0)), hash(i + float2(1.0, 1.0)), w.x), w.y);
}

half4 main(float2 u) {
  // 1. the surface point seen at this pixel
  float2 q = u;
  for (int i = 0; i < 8; i++) {
    float hq = F(q).b;
    q = mix(q, u - view * zmax * hq, 0.65);
  }
  float sd = D(q);
  float e = 0.8 / box.z;
  float2 g = float2(D(q + float2(e, 0.0)) - D(q - float2(e, 0.0)), D(q + float2(0.0, e)) - D(q - float2(0.0, e)));
  float2 outward = length(g) > 0.00001 ? normalize(g) : float2(0.0, 1.0);
  // the fringe takes its light from the surface just inside it (one surface, no seam at the outline)
  float2 qi = sd > -1.0 / box.z ? q - outward * (sd + 1.2 / box.z) : q;
  half4 s = F(qi);
  float h = s.b;
  float2 nxy = float2(s.r, s.g) * 2.0 - 1.0;
  float3 n = float3(nxy, sqrt(max(0.0, 1.0 - dot(nxy, nxy))));

  // 3a. the pile's run: combed down and out with the curve; spines straight out from the body
  float2 fq = q * fscale;
  float2 down = normalize(float2(n.x * 0.6, 0.75 + n.y * 0.35));
  float2 radial = length(q - ring.xy) > 0.001 ? normalize(q - ring.xy) : down;
  float2 comb = normalize(mix(down, radial, spiky));
  float2 across = float2(-comb.y, comb.x);
  float a = dot(fq, comb);
  float c = dot(fq, across);
  float fib = 0.45 * vnoise(float2(c * 3.4, a * mix(0.55, 0.22, spiky))) + 0.35 * vnoise(float2(c * 7.1 + 13.1, a * 1.1 + 3.0)) + 0.2 * vnoise(float2(c * 13.0 + 5.0, a * 2.0));
  float grain = vnoise(fq * 9.0);
  float clump = vnoise(fq * 0.09 + float2(3.7, 1.3));

  // the normal turned with the body (yaw about y, then pitch about x); past the side, the back's
  float cy = cos(turn.x); float sy = sin(turn.x);
  float cp = cos(turn.y); float sp = sin(turn.y);
  float3 r1 = float3(n.x * cy + n.z * sy, n.y, n.z * cy - n.x * sy);
  float3 r = float3(r1.x, r1.y * cp + r1.z * sp, r1.z * cp - r1.y * sp);
  float3 b1 = float3(n.x * cy - n.z * sy, n.y, -n.z * cy - n.x * sy);
  float3 rb = float3(b1.x, b1.y * cp + b1.z * sp, b1.z * cp - b1.y * sp);
  if (rb.z > r.z) r = rb;
  r = normalize(r + float3(across * (fib - 0.5) * mix(0.22, 0.45, spiky) * pile, 0.0));

  // 2. light: a key from the top left, a sky fill from above, the form's own occlusion, a back rim
  float3 L = normalize(float3(-0.5, -0.72, 0.5));
  float key = clamp((dot(r, L) + 0.22) / 1.22, 0.0, 1.0);
  key = key * key * (3.0 - 2.0 * key);
  float sky = 0.72 + 0.28 * (-r.y * 0.5 + 0.5);
  float occ = mix(0.5, 1.0, smoothstep(0.0, 0.55, h)) * mix(0.76, 1.0, clamp(r.z * 1.6, 0.0, 1.0));
  float rim = pow(1.0 - clamp(r.z, 0.0, 1.0), 3.0) * clamp(0.4 - r.y, 0.0, 1.0);

  // spines: dark at the root, paling to the tip
  float tipT = spiky * smoothstep(ring.z, ring.w, length(q - ring.xy));
  float3 colour = mix(base, tipc, tipT);
  float3 lin = pow(colour, float3(2.2));
  float3 deep = mix(lin * 0.42, lin * lin * 0.9, 0.45);
  float3 lit = lin * 1.3 + 0.02;
  float3 col = mix(deep, lit, key) * sky * occ;
  col *= mix(1.0, mix(mix(0.8, 0.62, spiky), mix(1.2, 1.32, spiky), fib) * mix(0.94, 1.06, grain), pile);
  col *= mix(0.96, 1.04, clump);
  col += (lin * 0.7 + 0.08) * rim * glow;
  col = mix(col, float3(dot(col, float3(0.3, 0.55, 0.15))) * 0.8, dim * 0.35);

  // 3b. the edge: a fine fringe of fibres of their own lengths, or a clean anti-aliased line
  float alpha = clamp(0.5 - sd * px, 0.0, 1.0);
  if (fur > 0.0) {
    float2 tang = float2(-outward.y, outward.x);
    float t = dot(fq, tang);
    float len = fur * (0.3 + 0.9 * (0.55 * vnoise(float2(t * 4.2, 0.5)) + 0.45 * vnoise(float2(t * 9.5, 7.0))));
    float reach = clamp(1.0 - sd / max(len, 0.001), 0.0, 1.0);
    float fringe = smoothstep(0.05, 0.7, reach) * mix(0.5, 1.0, vnoise(float2(t * 16.0, sd * fscale * 1.4)));
    alpha = sd < -0.6 ? 1.0 : max(alpha, fringe);
    col *= mix(1.0, 1.12, clamp(sd / max(fur, 0.001), 0.0, 1.0));
  }
  alpha *= opacity;

  float3 outc = pow(max(col, float3(0.0)), float3(1.0 / 2.2));
  return half4(half3(outc * alpha), half(alpha));
}
`;

export const plushEffect = Skia.RuntimeEffect.Make(SKSL);
if (!plushEffect && __DEV__) console.warn("[plush] shader failed to compile");

export type PartLook = {
  box: { x: number; y: number; w: number };
  sdPad: number;
  /** Texels across the form. */
  res: number;
  zmax: number;
  base: [number, number, number];
  fur: number;
  pile: number;
  px: number;
  glow: number;
  dim: number;
  fscale: number;
  spiky?: number;
  tip?: [number, number, number];
  ring?: [number, number, number, number];
  opacity?: number;
  /** How far the turn moves the surface (1 a free body; 0 when the rig turns it in perspective itself). */
  para?: number;
};

/** The uniform list, in the shader's order (a worklet: built per frame on the UI thread). */
export function uniforms(yaw: number, pitch: number, o: PartLook): number[] {
  "worklet";
  const tip = o.tip ?? o.base;
  const ring = o.ring ?? [0, 0, 0, 1];
  return [
    o.box.x,
    o.box.y,
    o.res / o.box.w,
    o.sdPad,
    Math.sin(yaw) * (o.para ?? 1),
    Math.sin(pitch) * (o.para ?? 1),
    yaw,
    pitch,
    o.zmax,
    o.base[0],
    o.base[1],
    o.base[2],
    o.fur,
    o.pile,
    o.px,
    o.glow,
    o.dim,
    o.fscale,
    o.spiky ?? 0,
    tip[0],
    tip[1],
    tip[2],
    ring[0],
    ring[1],
    ring[2],
    ring[3],
    o.opacity ?? 1,
  ];
}
