/** The chat's account events as the custom core hears them, and the custom core for a signed-in session (capability `custom_connectors`). */
import type { AccountEvent, ChatStore } from "@/core/chat/store";
import type { CustomChat, CustomEvent } from "./custom-core";

export function customChatOf(chat: ChatStore): CustomChat {
  return {
    get takesCustom() {
      return chat.takesCustomConnectors;
    },
    customProbe: (probeId, url) => chat.customProbe(probeId, url),
    customConnect: (connectId, returnTo, target) => chat.customConnect(connectId, target, returnTo),
    cancelConnect: (connectId) => chat.cancelConnect(connectId),
    disconnectAccount: (connectId, connection) => chat.disconnectAccount(connectId, connection),
    // a Sylo that takes none answers permissions_not_sent, so the switch never waits
    changePermissions: (requestId, connection, allow, from, signed) => chat.changePermissions(requestId, connection, allow, from, signed),
    onCustom: (listener) =>
      chat.onAccounts((event) => {
        const heard = customEventOf(event);
        if (heard !== undefined) listener(heard);
      }),
  };
}

export function customEventOf(event: AccountEvent): CustomEvent | undefined {
  switch (event.kind) {
    case "custom_proposed": {
      const f = event.proposed;
      if (f.code !== undefined) return f.probeId === undefined ? undefined : { kind: "custom_failed", probeId: f.probeId, code: f.code };
      if (f.proposalId === undefined || f.title === undefined || f.endpointHost === undefined || f.tools === undefined || f.toolNames === undefined)
        return undefined;
      return {
        kind: "custom_proposed",
        ...(f.probeId === undefined ? {} : { probeId: f.probeId }),
        proposal: {
          proposalId: f.proposalId,
          title: f.title,
          endpointHost: f.endpointHost,
          ...(f.authHost === undefined ? {} : { authHost: f.authHost }),
          runs: "sylo",
          tools: f.tools,
          toolNames: f.toolNames,
          by: f.by ?? "person",
          ...(f.source === undefined ? {} : { source: f.source }),
          ...(f.forTask === undefined ? {} : { forTask: f.forTask }),
          expires: f.expires ?? 0,
        },
      };
    }
    case "custom_consent":
      return { kind: "custom_consent", connectId: event.consent.connectId, url: event.consent.url, expires: event.consent.expires };
    case "account_result": {
      const r = event.result;
      return {
        kind: "account_result",
        connectId: r.connectId,
        outcome: r.outcome,
        ...(r.code === undefined ? {} : { code: r.code }),
        ...(r.connection === undefined ? {} : { connection: r.connection }),
      };
    }
    case "permissions_result":
      return {
        kind: "permissions_result",
        requestId: event.result.requestId,
        outcome: event.result.outcome,
        ...(event.result.code === undefined ? {} : { code: event.result.code }),
      };
    case "permissions_not_sent":
      return { kind: "permissions_not_sent", requestId: event.requestId };
    case "account_not_sent":
      return { kind: "account_not_sent", connectId: event.connectId };
    default:
      return undefined;
  }
}
