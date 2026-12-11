/**
 * The Hub's way in, for the Hub rows (Manage apps, the sidebar's Apps list): the route while the build has it (release.ts `hub`), else
 * null, and a row with no route is not drawn. One check, so the rows and the Hub's route appear together.
 */
import type { Href } from "expo-router";

import { RELEASE } from "@/release";

export const HUB_HREF = (RELEASE.hub ? "/hub" : null) as Href | null;
