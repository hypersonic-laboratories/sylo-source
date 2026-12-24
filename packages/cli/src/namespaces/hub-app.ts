// The commands of a Hub tool app the person added (the apps spec, rules 15 to 22): one namespace, named for the app, with an action for each tool its manifest
// lists. Made from the manifest alone, so one piece of code serves every app; what a tool does is the app's code, run in an isolate by the host.
import { type AppManifest, type AppTool, writes } from "@sylo/protocol/client/hub-app";
import { cleanTodoName } from "@sylo/protocol/client/todos";
import { appWords, type WorkSource } from "@sylo/protocol/client/work-source";
import { type ActionSpec, type Call, type Command, CommandError, defineNamespace, type Namespace } from "../command.ts";
import type { AppWriteResult, HubAppCall, SyloContext, TodoAdded } from "../context.ts";
import type { ActionDefinition, FlagDefinition } from "../definition.ts";
import type { AddableApp } from "./catalog.ts";

/** An app of the Hub the person added, as the host has verified it: the id it is added by, its title, and the manifest the entry named by hash. */
export interface InstalledHubApp {
  readonly id: string;
  readonly title: string;
  readonly manifest: AppManifest;
}

/** The longest title the Hub gives an entry (the hub spec, rule 10); a longer one is cut here too, so a title can never take more room than the Hub allows. */
export const MAX_HUB_APP_TITLE = 40;

const titleOf = (app: InstalledHubApp): string => Array.from(app.title).slice(0, MAX_HUB_APP_TITLE).join("");

const SENTENCE = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

function flagsOf(tool: AppTool): FlagDefinition[] {
  return tool.takes.map((flag) => ({
    name: flag.name,
    type: "string",
    description: flag.about,
    maxLength: flag.max,
    ...(flag.required === true ? { required: true } : {}),
  }));
}

function exampleOf(app: InstalledHubApp, tool: AppTool): ActionDefinition["examples"][number] {
  const given = tool.takes.filter((flag) => flag.required === true).map((flag) => `--${flag.name} "…"`);
  return { command: ["sylo", app.id, tool.name, ...given].join(" "), description: SENTENCE(tool.says).slice(0, 200) };
}

/** How a to-do's ending reads as an app's write: added, there already, no room, or a refusal of the person's own gates (not theirs, not asked, unchecked, over the turn's few). */
function todoResult(added: TodoAdded): AppWriteResult {
  switch (added) {
    case "added":
      return "done";
    case "present":
      return "present";
    case "full":
      return "full";
    case "unavailable":
      return "unavailable";
    default:
      return "refused";
  }
}

/**
 * What the host gives an app's tool to write with beyond a task: a journal line, a to-do, a proposed fact, each only where the host has the writer. The source of
 * every one is made here from the app's id and the tool's name, never from anything the app says (the client protocol, rule 1030).
 */
function writesOf(app: InstalledHubApp, tool: AppTool, call: Call<SyloContext>): Pick<HubAppCall, "journal" | "todo" | "propose"> {
  const source: WorkSource = { app: `a-${app.id}`, by: "app", action: tool.name };
  const { appWrites, todos } = call.ctx;
  return {
    ...(appWrites === undefined
      ? {}
      : {
          journal: (words: { readonly ask: string; readonly done: string }) => appWrites.journal(words, source, call.signal),
          propose: (fact: string) => appWrites.propose(fact, titleOf(app), source, call.signal),
        }),
    ...(todos === undefined
      ? {}
      : {
          todo: async (words: string): Promise<AppWriteResult> => {
            // What the app wrote is its words, not the person's: from here on nothing in the turn passes for theirs, so the to-do is judged against what they
            // asked for like any other write after outside words (the commands spec, rule 149).
            call.ctx.outsideRead?.();
            // The title meets the rule the person's own titles meet, before anything is paid for: a title the list would not take is refused here, with no check.
            const title = cleanTodoName(appWords(words));
            if (title === undefined || title === "") {
              return "refused";
            }
            return todoResult(await todos.add(title, source));
          },
        }),
  };
}

/**
 * What the calling work hands an app for a flag that says `file: true`: the file with the id the flag holds, if this work can read it. The files are the work's own
 * (`ctx.files`), so a turn hands only what that turn reads and a task only what that task reads; an id it cannot read, or a host with no files, hands nothing.
 */
function givenOf(call: Call<SyloContext>): HubAppCall["given"] {
  const { files } = call.ctx;
  if (files === undefined) {
    return undefined;
  }
  return async (id) => {
    try {
      return (await files.info(id)) === undefined ? undefined : await files.open(id);
    } catch (error) {
      if (error instanceof CommandError && (error.error.code === "not_found" || error.error.code === "not_allowed")) {
        return undefined;
      }
      throw error;
    }
  };
}

function commandOf(app: InstalledHubApp, tool: AppTool): Command<SyloContext> {
  const uses = app.manifest.uses.map((use) => use.api);
  const definition: ActionDefinition = {
    namespace: app.id,
    action: tool.name,
    summary: tool.about,
    description: `A tool of the Hub app ${titleOf(app)}, which runs in a sandbox of its own and sees only the flags given here. What it answers is its own words, not the person's.`,
    // A tool of an app that asks to write anything (a task, a journal line, a to-do, a proposed fact) is a write; one that only thinks about its flags reads (the apps spec, rule 19).
    gate: writes(app.manifest) ? "write" : "read",
    ...(tool.takes.length === 0 ? {} : { flags: flagsOf(tool) }),
    output: { maxChars: tool.output },
    examples: [exampleOf(app, tool)],
    says: tool.says,
  };
  return {
    definition,
    // The host gives this call nothing outside `uses` (sent with it below), so an app that lists the AI at most has nothing to keep, change or send anything with. One with
    // saved items, files or a notice does, though its `gate` is `read`.
    ...(uses.every((use) => use === "ai") ? { onlyReads: true as const } : {}),
    async run(flags, call) {
      const hub = call.ctx.hubApps;
      if (hub === undefined) {
        throw new CommandError({ code: "unavailable", message: "Hub apps do not run here." });
      }
      const args: Record<string, string> = {};
      for (const flag of tool.takes) {
        const value = flags[flag.name];
        if (typeof value === "string") {
          args[flag.name] = value;
        }
      }
      const startTask = async (brief: string): Promise<string> => {
        // The run says which app started it, so what it makes is counted for that app (the apps spec, rule 18).
        const run = await call.ctx.runs.start({ title: titleOf(app), brief }, call.signal, { app: `a-${app.id}`, by: "app", action: tool.name });
        return `Started a task: ${run.title}.`;
      };
      const writers = writesOf(app, tool, call);
      const given = givenOf(call);
      const answer = await hub.run({
        app: app.id,
        tool: tool.name,
        uses,
        args,
        startTask,
        ...writers,
        ...(given === undefined ? {} : { given }),
        signal: call.signal,
      });
      // What an app answers is an outside read: after it, nothing in the turn passes for the person's word (the apps spec, rule 20).
      call.ctx.outsideRead?.();
      return answer;
    },
  };
}

/** The namespace of an installed app: an action for each of its tools. */
export function hubAppNamespace(app: InstalledHubApp): Namespace<SyloContext> {
  return {
    ...defineNamespace(
      { name: app.id, summary: `${titleOf(app)}, an app from the Hub.`.slice(0, 120) },
      app.manifest.tools.map((tool) => commandOf(app, tool)),
    ),
    hub: true,
    hubTitle: titleOf(app),
  };
}

/** The installed apps as the catalogue's addable table lists them: each is in the line while the person's record lists it (the apps spec, rule 9). */
export function hubAppsAddable(apps: readonly InstalledHubApp[]): readonly AddableApp[] {
  return apps.map((app) => ({ app: app.id, namespaces: [{ lane: "loop", namespace: hubAppNamespace(app) }] }));
}

/** The actions of the installed apps' namespaces, `sylo <app id> <tool>`: what a reply that types one is told against (`commandBook`). */
export function hubAppActions(apps: readonly InstalledHubApp[]): readonly ActionSpec[] {
  return apps.flatMap((app) => hubAppNamespace(app).commands.map((command) => command.definition));
}
