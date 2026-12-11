/**
 * Sample documents for the sample-data build: what your Sylo's documents look like on the wire (their refs) and their bodies, which a
 * signed-in build fetches by id (features/chat/cards/artifacts/sample.ts answers for them here). A long report with a table that needs
 * sideways room, a short note, a task's checklist, and the three states a document can be in that is not simply whole: still being
 * written, never finished, and no longer kept.
 *
 * A ref's excerpt is made as the backend makes it (the protocol's `excerptOf`): the body's own Markdown, cut at a block boundary.
 *
 * The people and places are the mock world's (nobody here is real); links are example.com.
 */
import { excerptOf } from "@sylo/protocol/client/artifacts";
import { type ArtifactRef, documentFromRef } from "@/features/chat/cards/artifacts/wire";
import { HEAT_PUMP, SEMI_CHARMED } from "./pages";
import type { DocumentArtifact } from "./types";

const bytes = (s: string) => new TextEncoder().encode(s).length;

export const LAPTOPS_ID = "k3J9x0Qm1uV2aB7cD4eF5g";
export const PLAN_ID = "p7Lm2Qa9Xc4Vb1Nz8Rt6Yw";
export const NOTES_ID = "n2Qe5Hs8Dk1Wj4Ua7Pf0Ml";
export const FAILED_ID = "f4Zr6Tb3Gy9Ec2Ix5Ov8Kn";
export const GONE_ID = "g1Ax7Cm4Lp0Sd6Hu3Vy9Bq";
export const WRITING_ID = "w8Jd3Fn5Ra2Ks7Ye1Oh4Tz";
export const HEAT_PUMP_ID = "h5Pm8Wq2Zx6Nc1Vb4Ta9Ls";
export const SEMI_CHARMED_ID = "s2Cl7Ue9Fy3Dk5Rj1Ob8Gn";
export const HTML_ID = "t6Wn1Gv4Ho8Zc3Xe7Mq2Ap";

const LAPTOPS = `# The 5 best laptops for AI developers in 2026

*Researched October 16, 2026. All prices in US dollars. Benchmark figures are labelled **[verified]** when taken from a published third-party test (source cited) or **[est.]** when worked out from the memory-bandwidth formula or extrapolated. The formula gives theoretical ceilings: real runs land 10 to 40% lower.*

## The short version

| Category | Winner | Why |
| --- | --- | --- |
| Local models, the big ones | MacBook Pro 16" M5 Max, 128 GB | The only laptop that holds a 70B model whole in fast memory |
| Training and fine-tuning | Razer Blade 18 (RTX 5090 Laptop) | 24 GB of VRAM and the best CUDA support |
| Best value | HP ZBook Ultra G1a (Strix Halo, 128 GB) | Half the price of the Mac for most of its memory |
| Lightest | Surface Laptop Ultra | 1.3 kg and a day of battery |
| Linux first | Framework Laptop 16 | Repairable, and every part has a driver |

## How I tested

I read every published review from the last six months, kept the ones that ran the same models at the same quantisation, and ignored anything that did not say which model it ran. Where two sources disagreed by more than 15%, I used the lower number.

1. **Memory first.** A model that does not fit is a model that does not run, so I sorted by usable memory before anything else.
2. **Then bandwidth.** Tokens per second is close to memory bandwidth divided by the model's size in bytes.
3. **Then everything else:**
   - Weight and battery, because a laptop you leave at home does no work.
   - Fan noise under a sustained load, taken from the reviewer's own meter.
   - Price at the configuration that was tested, not the cheapest one.
     - Where a vendor only lists a "from" price, I used the closest tested build.
     - Taxes are not included.

## The five

### 1. MacBook Pro 16" with M5 Max

> If your work is *running* models rather than *training* them, there is no close second.

It has 128 GB of unified memory at 614 GB/s, so a 70B model at 4-bit (about 40 GB) runs at roughly 15 tokens per second **[verified]** and stays quiet while it does.

- Battery: about 9 hours of mixed use, and 3 hours of continuous inference.
- Weak spot: no CUDA, so anything written for it needs a port. See [the MLX notes](https://example.com/mlx-notes).
- Price: $7,000 as tested.

### 2. Razer Blade 18 with an RTX 5090 Laptop

The fastest for training and for anything that already speaks CUDA. 24 GB of VRAM is the ceiling: a 13B model fits comfortably, a 70B does not.

\`\`\`bash
# check what fits before you download it
nvidia-smi --query-gpu=memory.total,memory.used --format=csv
\`\`\`

It runs hot. Expect the fans at full speed under a long job, and keep it plugged in: on battery the GPU is limited to 80 W.

### 3. HP ZBook Ultra G1a

The surprise of the year. Strix Halo shares up to 96 GB of the 128 GB with the GPU, at a bandwidth of about 256 GB/s **[est.]**, so a 70B model runs at about 6 tokens per second. That is slow, but it runs, for $3,400.

### 4. Surface Laptop Ultra

The light one. It tops out at 64 GB, so it is for models up to about 30B. Choose it if you travel a lot and mostly call hosted models.

### 5. Framework Laptop 16

The one you can fix yourself. With the GPU module it reaches 16 GB of VRAM. Everything works on Linux from day one, which matters more than a benchmark if you live in a terminal.

## Side by side

| Laptop | Memory | Bandwidth | Weight | Battery | Price |
| --- | --- | ---: | ---: | ---: | ---: |
| MacBook Pro 16" M5 Max | 128 GB unified | 614 GB/s | 2.1 kg | 9 h | $7,000 |
| Razer Blade 18 | 24 GB VRAM + 64 GB | 896 GB/s | 3.1 kg | 3 h | $4,300 |
| HP ZBook Ultra G1a | 128 GB shared | 256 GB/s | 1.9 kg | 8 h | $3,400 |
| Surface Laptop Ultra | 64 GB | 273 GB/s | 1.3 kg | 14 h | $3,100 |
| Framework Laptop 16 | 16 GB VRAM + 64 GB | 576 GB/s | 2.4 kg | 5 h | $2,900 |

## What I would buy

- [x] Run big models: the MacBook Pro
- [x] Train and fine-tune: the Razer Blade
- [ ] Decide how much you will really travel with it
- [ ] Check your employer's laptop budget (they often cap at $3,500)

---

*Sources are listed in the notes file. Prices change weekly, so check before you buy.*
`;

const PLAN = `# Lisbon, October 24 to 28

Four nights, one bag each. Flights are booked (TAP, Thursday morning out and Monday evening back); the rest is a plan, not a booking.

## Days

### Friday

- Morning: Alfama on foot, starting at the top (tram 28 is full by 9)
  - Castelo de S. Jorge opens at 9:00
  - Lunch at the market in Campo de Ourique
- Afternoon: the river
  - Belem, for the tower and the pastries
  - Back by ferry

### Saturday

- LX Factory in the morning, before the crowds
- Dinner at 8:30: *Casa Lume*, the back room (booked, table for four)

### Sunday

Nothing planned. Priya wants to see the aquarium; Sam does not. Leave it open.

## Before we go

1. Renew the passport (it expires in March; most airlines want six months)
2. Download the offline map
3. Ask the landlord about the plants

## Money

| Item | Estimate |
| --- | ---: |
| Flights | $612 |
| Hotel, 4 nights | $540 |
| Food | $300 |
| Everything else | $150 |

Total about **$1,602**, which is under the $1,800 you set.
`;

const NOTES = `# Notes from the call with Northside Plumbing

Called at 10:15. Spoke to Dana.

- The cartridge is worn, not the washer
- They can come on Tuesday or Thursday morning
- The part is $38 and the visit is $95, which the landlord pays

> "It is the building's repair, so ask the landlord to approve it first."

Next: ask Ms. Chen to approve, then confirm a morning with Dana.
`;

const FAILED = `# Quarterly expenses summary

Travel: $4,212.80 across 14 receipts.

Meals: $1,846.15 across 31 receipts.

Software and subscriptions:`;

const WRITING = `# Where to stay in Porto

A first pass at the neighbourhoods, from the reviews you saved.

## Ribeira

The postcard one. Beautiful and loud until midnight; the hills are steep with a bag.`;

/** A web page (format html): a heading, a coloured box and a script that writes the time, so a render shows its styles and its script both ran. */
const HTML_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Hello from your Sylo</title>
<style>
body{font-family:system-ui,sans-serif;margin:0;padding:28px 22px;background:#f7f7fa;color:#1b1b1f}
h1{font-size:30px;margin:0 0 10px}
.box{background:#0a84ff;color:#fff;border-radius:16px;padding:22px;margin:18px 0;font-size:18px}
</style>
</head>
<body>
<h1>Hello from your Sylo</h1>
<p>A small page: a heading, a coloured box and a script.</p>
<div class="box">This box is blue because the page's own styles ran.</div>
<p id="when">The script has not run.</p>
<script>document.getElementById("when").textContent="The script ran at "+new Date().toLocaleTimeString()+".";</script>
</body>
</html>
`;

export const SAMPLE_BODIES: Record<string, string> = {
  [LAPTOPS_ID]: LAPTOPS,
  [PLAN_ID]: PLAN,
  [NOTES_ID]: NOTES,
  [FAILED_ID]: FAILED,
  [WRITING_ID]: WRITING,
  [HEAT_PUMP_ID]: HEAT_PUMP,
  [SEMI_CHARMED_ID]: SEMI_CHARMED,
  [HTML_ID]: HTML_PAGE,
};

const ref = (id: string, title: string, md: string, over: Partial<ArtifactRef> = {}): ArtifactRef => ({
  id,
  kind: "document",
  format: "md",
  title,
  version: 1,
  state: "ready",
  excerpt: excerptOf(md),
  bytes: bytes(md),
  at: "2026-10-16T09:00:00.000Z",
  changedAt: "2026-10-16T09:04:12.000Z",
  kept: false,
  ...over,
});

export const SAMPLE_REFS = {
  laptops: ref(LAPTOPS_ID, "AI dev laptops 2026 comparison", LAPTOPS, { version: 3, runId: "r_8f3a", seq: 142 }),
  plan: ref(PLAN_ID, "Lisbon trip plan", PLAN, { at: "2026-10-15T18:20:00.000Z", changedAt: "2026-10-15T18:22:00.000Z" }),
  notes: ref(NOTES_ID, "Call notes: Northside Plumbing", NOTES, { at: "2026-10-14T10:40:00.000Z", changedAt: "2026-10-14T10:40:00.000Z" }),
  failed: ref(FAILED_ID, "Quarterly expenses summary", FAILED, { state: "failed", version: 2 }),
  gone: ref(GONE_ID, "Old packing list", "", {
    bytes: 0,
    excerpt: "A packing list for the cabin weekend.",
    at: "2026-07-02T08:00:00.000Z",
    changedAt: "2026-07-02T08:00:00.000Z",
  }),
  heatPump: ref(HEAT_PUMP_ID, "How a heat pump works", HEAT_PUMP, { at: "2026-10-25T09:00:00.000Z", changedAt: "2026-10-25T09:01:30.000Z" }),
  semiCharmed: ref(SEMI_CHARMED_ID, "Semi-Charmed Life", SEMI_CHARMED, { at: "2026-10-25T09:10:00.000Z", changedAt: "2026-10-25T09:11:10.000Z" }),
  html: ref(HTML_ID, "Hello from your Sylo", HTML_PAGE, { format: "html", at: "2026-10-30T09:00:00.000Z", changedAt: "2026-10-30T09:00:30.000Z" }),
  writing: ref(WRITING_ID, "Where to stay in Porto", WRITING, { state: "writing", version: 4 }),
} satisfies Record<string, ArtifactRef>;

/** A sample document as the chat's card holds it: the ref's metadata, no body (the reader fetches it by id). */
export const sampleCard = (ref: ArtifactRef): DocumentArtifact => documentFromRef(ref);
