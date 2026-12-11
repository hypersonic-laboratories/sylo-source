// What Outlook's mail and calendar clients share of Microsoft Graph: the signed-in user's own resources, their ids, and how Graph writes times
// and addresses.
import * as z from "zod";
import { readable } from "./readable.ts";

/** The signed-in user on Graph's one `api` origin. */
export const GRAPH_ME = "https://graph.microsoft.com/v1.0/me";
export const OUTLOOK = "Outlook";

/** Graph's ids of messages, events and conversations: base64, its URL-safe form or not, so a path takes them encoded. */
const ID = /^[A-Za-z0-9_=+/-]{1,512}$/;

export function isOutlookId(id: string): boolean {
  return ID.test(id);
}

/** Times in UTC and bodies as plain text, which Graph converts from HTML itself; a body that still comes as HTML is read as text here. */
export const PREFER = { prefer: 'outlook.timezone="UTC", outlook.body-content-type="text"' } as const;

export const addressSchema = z.object({ emailAddress: z.object({ name: z.string().optional(), address: z.string().optional() }).optional() });
export const bodySchema = z.object({ contentType: z.string().optional(), content: z.string().optional() });

/** `Name <address>`, or whichever of the two Graph gave. */
export function addressText(value: z.infer<typeof addressSchema> | undefined): string {
  const name = value?.emailAddress?.name?.trim() ?? "";
  const address = value?.emailAddress?.address?.trim() ?? "";
  if (name === "" || name === address) {
    return address;
  }
  return address === "" ? name : `${name} <${address}>`;
}

export function bodyText(body: z.infer<typeof bodySchema> | undefined): string {
  const content = body?.content ?? "";
  return body?.contentType?.toLowerCase() === "html" ? readable("html", content).text : content;
}

/** A recipient as Graph takes one. */
export function recipient(address: string): { readonly emailAddress: { readonly address: string } } {
  return { emailAddress: { address } };
}

/** Graph's `YYYY-MM-DDTHH:MM:SS[.fffffff]` in UTC as an instant; undefined for anything else. */
export function utcInstant(dateTime: string | undefined, zone: string | undefined): number | undefined {
  const match = (dateTime ?? "").match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,7})?Z?$/);
  if (match === null || (zone !== undefined && zone !== "UTC")) {
    return undefined;
  }
  const at = Date.parse(`${match[1]}${(match[2] ?? "").slice(0, 4)}Z`);
  return Number.isFinite(at) ? at : undefined;
}

/** An instant as Graph's `dateTimeTimeZone` in UTC. */
export function utcDateTime(at: number): { readonly dateTime: string; readonly timeZone: "UTC" } {
  return { dateTime: new Date(at).toISOString().slice(0, 19), timeZone: "UTC" };
}
