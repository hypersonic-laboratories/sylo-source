// Runs a spec's vector cases through the test build of the module, in whichever runtime imports this: each case through the core's own
// dispatcher, compiled to WebAssembly, its outputs compared exactly and its refusals by code.

import { parseVectorFile, type VectorCase, VectorFields, type VectorValue } from "@sylo/vectors/vectors";
import { describe, expect, test } from "vitest";
import { type CompiledModule, SyloCrypto } from "../../ts/index.ts";
import type { TapeMap, TapeValue } from "../../ts/tape.ts";

/** The operations of each spec the core implements, and so the ones every WebAssembly runner runs every case of. */
export const OPERATIONS: Readonly<Record<string, readonly string[]>> = {
  "crypto-objects": [
    "cbor_encode",
    "cbor_decode",
    "object_id",
    "key_id",
    "decode_object",
    "derive_account",
    "derive_scope_secret",
    "derive_recipient",
    "derive_recovery_secret",
    "derive_activation",
    "recovery_words",
    "recovery_entropy",
    "seal",
    "open",
    "rewrap",
    "app_seal",
    "app_open",
    "sign_object",
    "verify_bundle",
    "verify_connection",
    "request_digest",
    "verify_request_proof",
    "verify_activation_request",
    "verify_cancel",
    "verify_web_unlock",
    "verify_intent",
    "open_intent_keys",
    "verify_approval",
    "verify_passkey",
    "verify_receipt",
    "open_deposit",
    "open_release",
    "unwrap_ark",
    "redeem_deposit",
    "use_key",
    "current_epoch",
    "seal_digest",
    "open_digest",
    "pair_share",
    "pair_key",
    "seal_box",
    "open_offer",
    "open_transfer",
    "entry_hash",
    "verify_companion",
    "verify_hands",
    "verify_host_fill_key",
    "vault_security",
    "seal_vault",
    "open_vault",
    "derive_fill_key",
    "seal_fill",
    "open_fill",
    "open_vault_labels",
    "seal_vault_fill",
    "seal_card",
    "open_card",
    "open_card_labels",
    "card_ref",
    "verify_card_approval",
    "verify_sso_approval",
    "card_lookup",
    "card_request",
    "card_answer",
    "otp_from_uri",
    "otp_code",
    "seal_otp",
    "open_otp_labels",
    "seal_otp_fill",
    "show_otp_code",
    "registrable_domain",
    "login_match",
    "allow_origin",
    "seal_login_fill",
    "seal_pod_login",
    "seal_pod_fill",
    "import_logins",
    "open_login_labels",
    "verify_call_approval",
    "verify_voice_consent",
    "sign_envelope",
    "verify_envelope",
    "covers_call",
    "covers_routine_action",
    "verify_preapproval",
    "covers_preapproved_action",
    "seal_part",
    "seal_segment",
    "open_part",
    "seal_backup",
    "seal_backup_segment",
    "rewrap_backup",
    "open_backup",
    "verify_host_proof",
    "verify_host_approval",
    "home_of",
    "verify_home_ticket",
    "derive_channel_key",
    "verify_tunnel_proof",
    "channel_handshake",
    "verify_channel_proof",
    "channel_seal",
    "channel_open",
    "verify_home_move",
    "open_home_release",
    "verify_home_receipt",
    "verify_home_receipts",
    "verify_home_manifest",
    "package_file_list",
    "package_file_list_pieces",
    "read_file_list_pieces",
    "check_package_file",
    "accept_view",
    "open_package_parts",
    "verify_mailbox_item",
    "open_epoch_link",
    "held_records",
    "open_scope_wrap",
    "seal_scope_wrap",
    "lapsed_head",
    "background_prepare",
    "background_finish",
    "verify_remote_grant",
  ],
  "crypto-objects-lock": [
    "decode_object",
    "app_open",
    "lock_public",
    "lock_item_wrap",
    "lock_item_unwrap",
    "lock_seal",
    "lock_open",
    "lock_items_digest",
    "lock_release_seal",
    "verify_lock_put",
    "verify_lock_open",
    "open_lock_releases",
    "lock_password_hash",
    "lock_password_wrap",
    "lock_password_unwrap",
  ],
  "crypto-objects-rotate": [
    "derive_recovery_signing",
    "head_digest",
    "chain_state",
    "replace_fork",
    "decode_object",
    "verify_bundle",
    "current_epoch",
    "open_epoch_link",
    "open_intent_keys",
    "redeem_deposit",
    "unwrap_ark",
    "open_transfer",
    "open_offer",
    "verify_cancel",
  ],
  "crypto-objects-peers": [
    "derive_peer_signing",
    "make_peer_card",
    "verify_own_card",
    "make_line_statement",
    "verify_own_line",
    "verify_contact_pin",
    "verify_person",
    "seal_peer_item",
    "open_peer_item",
    "check_peer_item",
    "decode_object",
    "verify_intent",
    "open_intent_keys",
    "seal_scope_wrap",
    "open_scope_wrap",
    "open_epoch_link",
    "open_transfer",
    "open_deposit",
  ],
  "crypto-objects-made": ["make_pod_login", "adopt_pod_login"],
  "crypto-objects-server": [
    "normalise_origin",
    "server_fingerprint",
    "make_server_proof",
    "verify_server_proof",
    "server_proof_refusal",
    "verify_connection_proofs",
    "members_digest",
    "name_activation",
    "open_kept_device",
    "seal_intent_keys",
    "decode_object",
    "verify_bundle",
    "open_offer",
  ],
  "crypto-objects-talk": [
    "derive_talk_keys",
    "seal_talk",
    "open_talk",
    "make_talk_card",
    "verify_own_talk_card",
    "verify_talk_card",
    "seal_talk_wrap",
    "open_talk_wrap",
    "direct_chat",
    "chat_run",
    "make_key_set",
    "open_key_set",
    "check_key_set",
    "seal_chat_message",
    "open_chat_message",
    "check_chat_message",
    "make_removal",
    "verify_removal",
    "make_card_entry",
    "verify_card_entries",
    "card_good",
    "make_alert",
    "open_alert",
    "seal_alert_keys",
    "open_alert_keys",
    "verify_bundle",
    "chain_state",
    "decode_object",
    "open_transfer",
    "open_kept_device",
    "open_vault",
    "open_vault_labels",
    "open",
  ],
  "crypto-objects-groups": [
    "make_member_entry",
    "verify_group_log",
    "seal_group_name",
    "open_group_name",
    "seal_member_name",
    "open_member_name",
    "join_key",
    "make_key_set",
    "open_key_set",
    "check_key_set",
    "seal_chat_message",
    "open_chat_message",
    "make_group_alert",
    "open_alert",
    "seal_alert_keys",
    "open_alert_keys",
    "decode_object",
    "verify_card_entries",
  ],
  "backend-api": [
    "service_string",
    "sign_request",
    "verify_request",
    "context",
    "log_hash",
    "log_pin_input",
    "log_pin_signed",
    "verify_log",
    "handoff_input",
    "verify_handoff",
    "place_input",
    "verify_place",
  ],
  "key-release": ["derive_keyrelease"],
  hub: ["verify_head", "check_index", "check_entry"],
  people: [
    "invite_keys",
    "join_proof",
    "check_join_proof",
    "contact_key",
    "accept_proof",
    "check_accept_proof",
    "seal_contact_card",
    "open_contact_card",
    "clean_photo",
    "seal_contact_photo",
    "open_contact_photo",
    "write_item_body",
    "read_item_body",
    "safety_code",
  ],
};

function tape(value: VectorValue): TapeValue {
  if (value instanceof VectorFields) {
    return fields(value);
  }
  return Array.isArray(value) ? (value as readonly VectorValue[]).map(tape) : (value as TapeValue);
}

function fields(value: VectorFields): TapeMap {
  return Object.fromEntries(value.names().map((name) => [name, tape(value.get(name))]));
}

/** The Rust side's claims file, crypto/vectors/coverage.json, as each runtime reads it. */
export interface Claims {
  readonly claims: readonly { readonly runner: string; readonly spec: string; readonly operations: readonly string[] }[];
}

/** Defines one test per case of `spec` that the core implements, run by an instance of the test build `load` gives. */
export function defineVectorTests(runtime: string, spec: string, text: string | readonly string[], load: () => Promise<CompiledModule>, claims: Claims): void {
  const file = parseVectorFile(text, spec, 1);
  const operations = OPERATIONS[spec] ?? [];
  const cases = file.cases.filter((vector) => operations.includes(vector.operation));

  describe(`${spec} ${file.version.major}.${file.version.minor} through WebAssembly in ${runtime}`, () => {
    let crypto: SyloCrypto | undefined;
    const instance = async (): Promise<SyloCrypto> => {
      crypto ??= SyloCrypto.instantiate(await load(), { environment: "local", allowTestInputs: true });
      return crypto;
    };

    test("the test build is the one running them", async () => {
      expect((await instance()).testInputs).toBe(true);
    });

    test("this runner claims exactly what it runs", () => {
      const runner = `core (WebAssembly, ${runtime})`;
      const claimed = claims.claims.filter((claim) => claim.runner === runner && claim.spec === spec).flatMap((claim) => claim.operations);
      expect([...claimed].sort()).toEqual([...operations].sort());
    });

    test("every operation it claims has cases", () => {
      expect(operations.filter((operation) => !file.cases.some((vector) => vector.operation === operation))).toEqual([]);
    });

    test.for(cases)("$id", async (vector: VectorCase) => {
      const result = (await instance()).runVector(spec, vector.operation, fields(vector.inputs));
      if ("error" in vector) {
        expect(result).toEqual({ ok: false, code: vector.error });
      } else {
        expect(result).toEqual({ ok: true, outputs: fields(vector.expected) });
      }
    });
  });
}
