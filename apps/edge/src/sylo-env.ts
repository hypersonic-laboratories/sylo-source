// The bindings your Sylo reads: moved out of sylo.ts.

import type { AccountSpendEnv } from "./account-spend.ts";
import type { HomeEnv } from "./at-home/backend.ts";
import type { HomeRouteEnv } from "./box/home-route.ts";
import type { SyloBoxEnv } from "./box/sylo-box.ts";
import type { ChatEnv } from "./chat/chat-stub.ts";
import type { ComposioEnv } from "./connectors/composio/client.ts";
import type { ConnectSettingsEnv } from "./connectors/settings.ts";
import type { ErrorsEnv, ReportsEnv } from "./errors.ts";
import type { GuestEnv } from "./guest.ts";
import type { HqEnv } from "./hq.ts";
import type { KeyReleaseEnv } from "./keyrelease.ts";
import type { MepediaSeedEnv } from "./mepedia-seed.ts";
import type { EmbedEnv } from "./model/embed.ts";
import type { GeocodeEnv } from "./model/geocode.ts";
import type { NewsEnv } from "./model/news-search.ts";
import type { PictureJudgeEnv } from "./model/picture-judge.ts";
import type { PictureEnv } from "./model/picture-make.ts";
import type { TranscribeEnv } from "./model/transcribe.ts";
import type { SearchEnv } from "./model/web-search.ts";
import type { NameTokensEnv } from "./name-tokens.ts";
import type { NewsPool } from "./news-pool.ts";
import type { ArticleWriterEnv } from "./page-articles.ts";
import type { PhoneCallEnv } from "./phone/call-stub.ts";
import type { PhoneEnv } from "./phone/config.ts";
import type { SfuEnv } from "./phone/sfu.ts";
import type { SlackEnv } from "./slack/config.ts";
import type { SourceRecitationEnv } from "./source-recitation.ts";
import type { SparksEnv } from "./sparks.ts";
import type { Sylo } from "./sylo.ts";

/** The bindings your Sylo reads. */
export interface SyloEnv
  extends MepediaSeedEnv,
    NameTokensEnv,
    ArticleWriterEnv,
    SourceRecitationEnv,
    AccountSpendEnv,
    SparksEnv,
    SearchEnv,
    PictureEnv,
    NewsEnv,
    EmbedEnv,
    GeocodeEnv,
    PictureJudgeEnv,
    TranscribeEnv,
    ErrorsEnv,
    ReportsEnv,
    ConnectSettingsEnv,
    ComposioEnv,
    KeyReleaseEnv,
    SyloBoxEnv,
    HomeRouteEnv,
    PhoneEnv,
    SlackEnv,
    PhoneCallEnv,
    ChatEnv,
    SfuEnv,
    HomeEnv,
    HqEnv,
    GuestEnv {
  readonly SYLO: DurableObjectNamespace<Sylo>;
  /** The shared story pool (./news-pool.ts), one object; without it the Feed writes each edition itself. */
  readonly NEWS_POOL?: DurableObjectNamespace<NewsPool>;
  readonly SYLO_ENV?: string;
  /** The environment a standalone server signs under (`SigningEnv`, ./env.ts): unset, production; `staging` for tests. Read only on a standalone server. */
  readonly STANDALONE_ENVIRONMENT?: string;
  /** A standalone server's day of paid work per account, in dollars (`readSpendDay`, ./services/spend-day.ts): unset, 20; `off`, none. Elsewhere ignored. */
  readonly SPEND_DAY_USD?: string;
  /** `off` reads no live Hub (the tests set it); unset, the deployment reads its own. */
  readonly HUB_LIVE?: string;
  /**
   * The lowest minor of the home spec a relay takes from a home's runtime (the home spec, rule 39): the lowest of the two newest app releases'
   * runtimes. Unset, 0: every runtime of this version is taken.
   */
  readonly HOME_MINOR_FLOOR?: string;
  /** Mepedia's page writer: `2` turns on its filing step (the import reader files a fact on a subject its quote only calls "my company"); unset or anything else, off. */
  readonly MEPEDIA_WRITER?: string;
  /** Mepedia's nightly merge of the facts about each subject: `1` runs it (and hands the page writer only current facts); unset or anything else, the step does nothing and makes no call. */
  readonly MEPEDIA_MERGE?: string;
  /**
   * Core memory (core-memory-desk.ts): "1" offers `sylo memory`, carries its two lists in the prompt and runs its review, for accounts whose loop mode has the
   * general memory. Anything else, and where it is not set, there is none: the command line, the prompt and the alarm are as they were.
   */
  readonly CORE_MEMORY?: string;
  /**
   * Learned skills (learned-skills-desk.ts): "1" keeps the record of how the skills your Sylo made are used, runs the review that proposes one after enough
   * work and the upkeep that retires one nobody reads, for accounts whose loop mode offers bundles. Anything else, and where it is not set, there is none.
   */
  readonly LEARNED_SKILLS?: string;
  /** Local dev only: the idle tail in milliseconds, so a trial of the sealed state need not wait minutes. Staging and production ignore it. */
  readonly IDLE_TAIL_MS?: string;
  /** A home built for a local backend only: a fixed wait between its tunnels, in milliseconds, so its tests reconnect at a known time (`tunnelWaitMs`). Elsewhere ignored. */
  readonly HOME_TUNNEL_WAIT_MS?: string;
  /** Local dev only: how long an action waits under a pre-approval, shorter than its 20 seconds, for trials and tests. Elsewhere ignored. */
  readonly PREAPPROVAL_HOLD_MS?: string;
  /** Local dev only: how long a conversation keeps reading the memory index it read, in milliseconds, so tests need not wait minutes (`homeSteadyMs`). Elsewhere ignored. */
  readonly HOME_STEADY_MS?: string;
  /** Local dev only: `off` has no chat turn's first call asked ahead of its intake plan (`speculatesFirst`), as the edge tests' scripted models count every call. Elsewhere ignored. */
  readonly SPECULATE_FIRST?: string;
  /** Local dev only: `off` has no client connection counted gone for its silence (`clientSilenceOn`), as the edge tests move the clock by days with devices connected. Elsewhere ignored. */
  readonly CLIENT_SILENCE?: string;
  /** Shortens the wait of a task's start for a Chrome whose link just dropped, in a local deployment alone (`chromeStartWaitMs`). */
  readonly CHROME_START_WAIT_MS?: string;
  /** Shortens how long a person has to answer a browser task that handed them its page, in a local deployment alone (`watchTimes`). */
  readonly HANDOVER_ANSWER_MS?: string;
  /** Local dev only: `1` gives a dev user's plaintext Sylo the index search by meaning reads (`plainMemoryIndex`), as an account's has; the bench sets it. Elsewhere ignored. */
  readonly DEV_MEMORY_INDEX?: string;
  /** Cloudflare Images, which measures and re-encodes a feed post's pictures; without it posts have none. */
  readonly IMAGES?: ImagesBinding;
  /** The Worker Loader behind `sylo calc run` (`sandbox.ts`): code runs in an isolate with no network and no data of the person's; without it the command says it is not offered. */
  readonly LOADER?: WorkerLoader;
  /** The backend's origin, a Worker secret: an account's Sylo reads its key bundle there and sends its records there. */
  readonly BACKEND_URL?: string;
  /**
   * A standalone server's backend in its own container, a service its configuration binds (workerd's `external`): the requests to `BACKEND_URL` go through
   * it, so the global outbound stays public-only. Unbound, they go over the outbound fetch (`Services.backendTransport`). Read only on a standalone server.
   */
  readonly BACKEND?: Fetcher;
  /** The edge's service key, `<name>:<base64url of its 32-byte private key>`, which signs every request to the backend. */
  readonly EDGE_SERVICE_KEY?: string;
  /**
   * A standalone server's identity (`StandaloneEnv`, ./services/standalone.ts): its key's seed, a secret the edge alone holds; the key's id, public; its one
   * origin; how a sign-in code reaches the person (`email` or `printed`). Read only on a standalone server, and ignored everywhere else.
   */
  readonly SERVER_KEY?: string;
  readonly SERVER_KEY_ID?: string;
  readonly SERVER_ORIGIN?: string;
  readonly SIGN_IN_CODE?: string;
  /**
   * The key the HMACs of the codes and refresh tokens our OAuth clients gave an account are made under (64 hex characters, 32 random bytes), a
   * Worker secret: without it a home's gateway exchanges and renews nothing (the home spec, rule 72; `home/issued.ts`).
   */
  readonly HOME_TOKEN_KEY?: string;
  /** The trace key's public half (32 bytes in base64url), a var: without it no trace is kept (client protocol, rule 650). */
  readonly DEBUG_TEAM_RECIPIENT?: string;
  /** The accounts the deployment keeps traces for, comma-separated (rule 650), a Worker secret; unset, nobody's. */
  readonly DEBUG_ACCOUNTS?: string;
  /**
   * Staging only: the accounts whose Sylo, and with it its browser box, is created in the United States' jurisdiction rather than staging's EU one,
   * comma-separated, at most 16, a Worker secret (`syloJurisdictionFor`). For the bench accounts, so a bench run sees sites as production's box does.
   * Each is an account id as the Sylo's name begins with (`<account>.main`, base64url, the same ids `DEBUG_ACCOUNTS` takes): any other form matches nothing.
   */
  readonly US_SYLOS?: string;
}
