/**
 * Sample pictures for the sample-data build: two small WebPs (a landscape and a portrait) as your Sylo's pictures arrive, a ref each and the body
 * `artifact_get` answers (the WebP in base64), so the card and the Library draw the same as a signed-in build. The prompts are the mock world's.
 */

import { pictureExcerpt } from "@sylo/protocol/client/artifacts";
import { type ArtifactRef, pictureFromRef } from "@/features/chat/cards/artifacts/wire";

import type { PictureArtifact } from "./types";

export const LANDSCAPE_ID = "pic1Sunset0Hills4Lisbo";
export const PORTRAIT_ID = "pic2Morning1Skyline7Fo";
export const HEDGEHOG_ID = "pic3Hedgehog2Autumn9Le";

const LANDSCAPE = [
  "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",
  "AAAAAAAAAAAAAA==",
].join("");

const PORTRAIT = [
  "UklGRuoHAABXRUJQVlA4IN4HAABwWACdASqAAQACPsFgplCnpagiolkJQQAYCWlu4WUu8CKM9QSF45k7wwvwDo/31f9Tf7d2j/5/8Xfo+FU6hv7h9pnoDKCc",
  "c7W/2pZgSoIYd+vXoY1YAKoy8fIXDLx8hcMvHVUdx33bIkvmSXzJL5kjcYDixZYssXbtIdxNjaa6CFWOZOe4KRCJvj3AM8RMojuPEw9gp4l3GBUgp9DpM9Ij",
  "L5YssP42c1D2c1HU27KTstIpsIBzyedJEl8yS+ZJfJCG8Da+e4KU4ldtCnw+lsbZ/A2vz0usqbW9Gmw9E0idtpysjJPj7Ga5F5CM9Iz0jPSNwFzsFsaIJkEU",
  "SWtwlyr63o3QZDTkfuS5/z0nZ8Y8vN1aoBpsPRnw1tMah6JXmqtATGJaLY02IGsscy+F7FA2YYlVYC6Jq1yvmW2otozzHr5FXE0NQZADwABrHGPCzMC8hO5H",
  "609cdrLZxwV8xztVf5dVW/mP6Y8Dq+dWyeeneHl2xB1ca0ZdiBup9zW+ewsX+8XZblfj4rHqLBV8N9UFSXOUyCKxTqksAHpX3+agtt3GoKs3rgyM734PaMX6",
  "cdUY5F1vV5h78b0mBOYfidRAFc1WIQcvsbMpYJEXmY+8QTtWVqB9ZIogs9qnak3/xY/BRPmBeE5A+r0Y8S4ZS64CWxqrIGXoW6tnLlQcFgggGAYAAAKYXDgQ",
  "OGBWy54kogCEpZUS1aEpyvBRAuciYEkI1wAd+GZV+PMGvcjLx8hQh/NzrwjlfKGMRmGOLSTr4LJC6I9Q3zr0pH8rGVSAQqiDudeHbcJjHQt93A2mXKGVN0CJ",
  "uqDAn/vU7YLFU9E9I74+Vr+BtkRsw2qYsTxVkRYVRAPgsJ5+cc6ZAT/3a9mE6apNS2OKIB0EKogHQa9zNOghVEA6CFUQDoIVRAOghVEA6CFUQDoIVRAOghVE",
  "A6CFUQDoIVRAOghVEA50AAD+8b3/xd5s9FhZ/r1w70r7hz8EAAAAVdd0v5xGmvtixRHNT7JroIq4NtvAgc6dS1STDA3CU+Lq+ONAAALpy0AAgh8Xom3g4kv4",
  "a5kIRi+bfddq5CLBOIO+i+ug6NzFuxeNM0aYAcFI0hrR74i8vkqMDOKhww2Bhbe1x92KhU+NwyMfLekDqttiR5FZHXGeVaL4pw+F8p9pIy7JjOZ4ap0gp64l",
  "lGhrSNvi5yPjdJGfeEBu/Of97kJ+hDgWtEayKAOQ+7QK3HDIsVwI5rdrl1YYtaGp4Jd+8UL+qPuuE/5Z5senP7KgiGIS5YEtJKDqE8cVvAQB+6065/ninEmr",
  "cG6PfIKDQubrYyuiFMUGUg651qM8BURn8FBzpshGUmsYvuyjP+on/Zi7EhvIoglP53hs3Uf6M/n/7WLzr2BnmgVfJKs9UQ2SeEyIwBaFBifHdj+HUa2zgPuF",
  "JzanwmZo9n8VWO1E2kO1/9Hg2wJo+CbErZP0KNDpkju1GBXyNrnAiAFFlRsJtB38E0SM019gohnCjR8pBIKBWm9AUwnCvzKWD18ML0WAJk3unEXLTErWFH1W",
  "RkmCTx0WAZ/Fo3tLZZ85vxLBGH7fvhhuBWZG8NdtmdQstdrgOnzQlp8xxnyFAEvcA6W4gIpTF8KCq8MIoilgg7z/IkTSQlldiDcKoIgvc22Su/yw6SA0PCjq",
  "WK0s60vPfk+CeRAGxmX9HU7LQRha2+UhjklJh4cLxaNnMoOEgXNWp9bjr09leQlfkkQvKYP5YetfZlS2shlmGklCOSiBdnMYsJFhPyCWAu2eUcqXvxuGBW4c",
  "fXEtTHwHvVtYucg9wAL1VRdd2c4e46pDaySVrLNjQjLedLd9wHT+DEQsTclkllzr6gR0UYfyupNJ8+jnfZwN1K6RhGL7OPLpLz7O54xez9gsnLz1s2D1xZh8",
  "0lIhgOGa1tRUQnYfuJIAYMoTeP7GCUUt46jRf9PT5Hsgr4jEpZYVnyu0GAizXeFkbdzK+Ouml2JVtw0Gm1GXRY2dKd98aVud31IOKmq3P5yh8bt0iCE7g2nU",
  "jsJTebaIGWlR49LEu5ZxYu7HNY6D8rEJ+wNRt4119e4dB+WEawP+vVQD4rKHkZCSAO46pEo6D8sI2Pj1WE3ITf1DQKkl2t/G6q9LYXQvLs1Ddx8S3wAGvaTv",
  "UH63D+1HZR9NAS7iouhM0GIDPWci+oSmk5XAQ+a+y2kSTYJBkBWEAM21swOfNOpt0t4zhtWtzyBmWxO8VO6Q4yUK4wIyMnDT4E3oEB24hCsxpPloEVpejhPO",
  "V7Aint+JagT/DDmXTAQ92yZ3RFBZgv1gCb2BcHEJs2AJAvcVeP2xlED2uZvvYkckLNW/DW4N4Gu9tNBf4ZkQ7h4+rF9NOqB+ZRA9rmXG1amAY7EEDnxpX7Nr",
  "ZgZfTGAC1SQXk7q8r4dy6pnw09boiEk6VCwZwiTSZoPWIAAXEAd1EV0vdn4HrJjwczKnanjMlwGmo9zKnFPR5FPsLcPGuaEbGAXrb9Sde/LIemm0wYRvnIiX",
  "WcpkwXOfv/m3aQARG/lOalSGkIQ5Tao8HAiGQDN3OZkjZ5oiuXH7J8RSskaNTy2XptotHaxF8aVS/M4ARjVzqbTtWV3QBImNDTNoSD6cd30DU8tl6baLR2o2",
  "h4OBEMgGbucy4MITRXPAAACVaudTZlszMc8wAAAA4PgAAAACMeIAAAAAAAAAAAAAAAAAAAAA",
].join("");

const ref = (id: string, title: string, width: number, height: number, body: string, at: string): ArtifactRef => ({
  id,
  kind: "picture",
  format: "webp",
  title,
  version: 1,
  state: "ready",
  excerpt: pictureExcerpt(width, height),
  bytes: body.length,
  at,
  changedAt: at,
  kept: false,
});

export const SAMPLE_PICTURE_REFS = {
  wide: ref(LANDSCAPE_ID, "A purple sunset over rolling hills, soft and painterly", 512, 384, LANDSCAPE, "2026-10-26T09:00:00.000Z"),
  // a prompt past the title's 120 code points, as an earlier Sylo kept it (cut on a code point, mid-word): the caption a card must not show cut
  long: ref(
    HEDGEHOG_ID,
    "A hedgehog sitting in a patch of autumn leaves, warm late-afternoon light, soft watercolour illustration, cozy and frien",
    512,
    384,
    LANDSCAPE,
    "2026-10-26T09:10:00.000Z",
  ),
  tall: ref(PORTRAIT_ID, "Misty morning skyline in pale blue and peach", 384, 512, PORTRAIT, "2026-10-26T09:05:00.000Z"),
} satisfies Record<string, ArtifactRef>;

export const SAMPLE_PICTURE_BODIES: Record<string, string> = { [LANDSCAPE_ID]: LANDSCAPE, [PORTRAIT_ID]: PORTRAIT, [HEDGEHOG_ID]: LANDSCAPE };

/** A sample picture as the chat's card holds it: the ref's metadata, no body (the card fetches it by id). */
export const samplePictureCard = (ref: ArtifactRef): PictureArtifact => pictureFromRef(ref);
