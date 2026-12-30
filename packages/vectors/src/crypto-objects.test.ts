// Checks the crypto objects spec's vector file: the format, and that every case names an operation and an error code of the spec. This runs
// no case: the Rust crypto core runs them, and TypeScript runs no Sylo protocol crypto.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parseVectorFile, vectorFilePath, vectorFilePaths } from "./vectors.ts";

const repoRoot = new URL("../../../", import.meta.url);
const file = parseVectorFile(
  vectorFilePaths("crypto-objects", 1).map((path) => readFileSync(new URL(path, repoRoot), "utf8")),
  "crypto-objects",
  1,
);

// The spec's operations table and error table.
const OPERATIONS = [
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
  "seal_digest",
  "open_digest",
  "sign_object",
  "verify_bundle",
  "current_epoch",
  "verify_connection",
  "request_digest",
  "verify_request_proof",
  "verify_activation_request",
  "verify_cancel",
  "verify_web_unlock",
  "verify_intent",
  "open_intent_keys",
  "verify_approval",
  "use_key",
  "verify_receipt",
  "verify_passkey",
  "open_deposit",
  "redeem_deposit",
  "open_release",
  "unwrap_ark",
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
];
const ERRORS = [
  "too_large",
  "malformed",
  "non_canonical",
  "unsupported_version",
  "wrong_type",
  "unknown_kem",
  "no_current_epoch",
  "invalid_object",
  "unknown_critical_extension",
  "chain_broken",
  "invalid_key",
  "bad_signature",
  "epoch_key_changed",
  "dev_device",
  "chain_too_large",
  "wrong_account",
  "stale_bundle",
  "bundle_fork",
  "unknown_bundle_head",
  "unknown_key",
  "wrong_key_role",
  "not_yet_valid",
  "expired",
  "wrong_parent",
  "wrong_audience",
  "wrong_challenge",
  "wrong_intent",
  "wrong_request",
  "cancelled",
  "wrong_recipient",
  "wrong_context",
  "not_authenticated",
  "open_failed",
  "scope_not_granted",
  "key_mismatch",
  "wrong_action",
  "wrong_run",
  "approval_used_up",
  "auth_mismatch",
  "wrong_word_count",
  "unknown_word",
  "bad_checksum",
  "change_mismatch",
  "invalid_share",
  "wrong_pairing",
  "wrong_code",
  "wrong_device",
  "vault_downgrade",
  "vault_unsupported",
  "wrong_item",
  "stale_item",
  "wrong_fill",
  "wrong_origin",
  "not_verified",
  "wrong_until",
  "rotation_missing",
  "wrong_kind",
  "card_code",
  "wrong_recogniser",
  "wrong_host",
  "wrong_request",
  "wrong_amount",
  "wrong_card",
  "bad_answer",
  "answer_holds_card",
  "outcome_unknown",
  "invalid_otp",
  "unsupported_otp",
  "public_suffix",
  "already_allowed",
  "not_own",
  "never_fill",
  "wrong_take",
  "wrong_allow",
  "wrong_part",
  "out_of_order",
  "wrong_backup",
  "truncated",
  "home_mismatch",
  "not_home",
  "already_home",
  "old_ticket",
  "wrong_package",
  "already_used",
  "home_only",
];
// Codes only an operation no vector runs gives: `card_pay`'s send, and a client refusing a plaintext Sylo while its chain names a home (rule 284).
const NO_CASE = ["outcome_unknown", "home_only"];
// The codes of change `rotate` (rules 334, 335, 338 and 339), whose cases are in the rotation's own vector file.
const ROTATE_ERRORS = ["statement_missing", "old_identity", "rotated_epoch"];

describe(`crypto-objects ${file.version.major}.${file.version.minor} vector file`, () => {
  const operations = new Set(file.cases.map((vector) => vector.operation));
  const succeeding = new Set(file.cases.flatMap((vector) => ("error" in vector ? [] : [vector.operation])));
  const codes = new Set(file.cases.flatMap((vector) => ("error" in vector ? [vector.error] : [])));

  test("names only the spec's operations and error codes", () => {
    expect([...operations].filter((operation) => !OPERATIONS.includes(operation))).toEqual([]);
    expect([...codes].filter((code) => !ERRORS.includes(code))).toEqual([]);
  });

  test("covers every operation with a case that succeeds, and every error code", () => {
    expect(OPERATIONS.filter((operation) => !succeeding.has(operation))).toEqual([]);
    expect(ERRORS.filter((code) => !codes.has(code) && !NO_CASE.includes(code))).toEqual([]);
    expect(NO_CASE.filter((code) => codes.has(code))).toEqual([]);
  });
});

// The Locked folder's vectors (rules 303 to 307) are their own file, so the main one stays within the formatter's size cap.
const LOCK_OPERATIONS = [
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
];
const lockFile = parseVectorFile(readFileSync(new URL(vectorFilePath("crypto-objects-lock", 1), repoRoot), "utf8"), "crypto-objects-lock", 1);

describe(`crypto-objects-lock ${lockFile.version.major}.${lockFile.version.minor} vector file`, () => {
  test("names only its operations and covers each with a case that succeeds", () => {
    const named = new Set(lockFile.cases.map((vector) => vector.operation));
    const succeeding = new Set(lockFile.cases.flatMap((vector) => ("error" in vector ? [] : [vector.operation])));
    expect([...named].filter((operation) => !LOCK_OPERATIONS.includes(operation))).toEqual([]);
    expect(LOCK_OPERATIONS.filter((operation) => !succeeding.has(operation))).toEqual([]);
  });
});

// The vectors of change `rotate` (rules 330 to 343) are their own file too: its four operations, and the shared ones its cases also use.
const ROTATE_OPERATIONS = [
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
];
const rotateFile = parseVectorFile(readFileSync(new URL(vectorFilePath("crypto-objects-rotate", 1), repoRoot), "utf8"), "crypto-objects-rotate", 1);

describe(`crypto-objects-rotate ${rotateFile.version.major}.${rotateFile.version.minor} vector file`, () => {
  test("names only its operations and the spec's error codes, and covers each operation with a case that succeeds", () => {
    const named = new Set(rotateFile.cases.map((vector) => vector.operation));
    const succeeding = new Set(rotateFile.cases.flatMap((vector) => ("error" in vector ? [] : [vector.operation])));
    const codes = new Set(rotateFile.cases.flatMap((vector) => ("error" in vector ? [vector.error] : [])));
    expect([...named].filter((operation) => !ROTATE_OPERATIONS.includes(operation))).toEqual([]);
    expect(ROTATE_OPERATIONS.filter((operation) => !succeeding.has(operation))).toEqual([]);
    expect([...codes].filter((code) => !ERRORS.includes(code) && !ROTATE_ERRORS.includes(code))).toEqual([]);
  });

  test("covers every code the change adds, and no other file's case names one", () => {
    const codes = new Set(rotateFile.cases.flatMap((vector) => ("error" in vector ? [vector.error] : [])));
    expect(ROTATE_ERRORS.filter((code) => !codes.has(code))).toEqual([]);
    const elsewhere = [...file.cases, ...lockFile.cases].flatMap((vector) => ("error" in vector ? [vector.error] : []));
    expect(ROTATE_ERRORS.filter((code) => elsewhere.includes(code))).toEqual([]);
  });
});

// The vectors of change `peers` (rules 344 to 359) are their own file too: its ten operations, and the eight shared ones its cases also use.
const PEERS_OPERATIONS = [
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
];
// The codes the change adds, whose cases are in its own vector file.
const PEERS_ERRORS = ["stale_sender_key", "item_mismatch", "contact_mismatch", "stale_card", "stale_pin", "stale_line", "line_broken", "line_mismatch"];
const peersFile = parseVectorFile(readFileSync(new URL(vectorFilePath("crypto-objects-peers", 1), repoRoot), "utf8"), "crypto-objects-peers", 1);

describe(`crypto-objects-peers ${peersFile.version.major}.${peersFile.version.minor} vector file`, () => {
  test("names only its operations and the spec's error codes, and covers each operation with a case that succeeds", () => {
    const named = new Set(peersFile.cases.map((vector) => vector.operation));
    const succeeding = new Set(peersFile.cases.flatMap((vector) => ("error" in vector ? [] : [vector.operation])));
    const codes = new Set(peersFile.cases.flatMap((vector) => ("error" in vector ? [vector.error] : [])));
    expect([...named].filter((operation) => !PEERS_OPERATIONS.includes(operation))).toEqual([]);
    expect(PEERS_OPERATIONS.filter((operation) => !succeeding.has(operation))).toEqual([]);
    expect([...codes].filter((code) => !ERRORS.includes(code) && !ROTATE_ERRORS.includes(code) && !PEERS_ERRORS.includes(code))).toEqual([]);
  });

  test("covers every code the change adds and its new uses of old_identity and rotated_epoch, and no other file's case names a new one", () => {
    const codes = new Set(peersFile.cases.flatMap((vector) => ("error" in vector ? [vector.error] : [])));
    expect([...PEERS_ERRORS, "old_identity", "rotated_epoch"].filter((code) => !codes.has(code))).toEqual([]);
    const elsewhere = [...file.cases, ...lockFile.cases, ...rotateFile.cases].flatMap((vector) => ("error" in vector ? [vector.error] : []));
    expect(PEERS_ERRORS.filter((code) => elsewhere.includes(code))).toEqual([]);
  });
});

// The vectors of change `pod-made-logins` (rules 360 to 362) are their own file too: its two operations.
const MADE_OPERATIONS = ["make_pod_login", "adopt_pod_login"];
// The code the change adds, whose cases are in its own vector file.
const MADE_ERRORS = ["not_made"];
const madeFile = parseVectorFile(readFileSync(new URL(vectorFilePath("crypto-objects-made", 1), repoRoot), "utf8"), "crypto-objects-made", 1);

describe(`crypto-objects-made ${madeFile.version.major}.${madeFile.version.minor} vector file`, () => {
  test("names only its operations and the spec's error codes, and covers each operation with a case that succeeds", () => {
    const named = new Set(madeFile.cases.map((vector) => vector.operation));
    const succeeding = new Set(madeFile.cases.flatMap((vector) => ("error" in vector ? [] : [vector.operation])));
    const codes = new Set(madeFile.cases.flatMap((vector) => ("error" in vector ? [vector.error] : [])));
    expect([...named].filter((operation) => !MADE_OPERATIONS.includes(operation))).toEqual([]);
    expect(MADE_OPERATIONS.filter((operation) => !succeeding.has(operation))).toEqual([]);
    expect([...codes].filter((code) => !ERRORS.includes(code) && !MADE_ERRORS.includes(code))).toEqual([]);
  });

  test("covers the code the change adds, and no other file's case names it", () => {
    const codes = new Set(madeFile.cases.flatMap((vector) => ("error" in vector ? [vector.error] : [])));
    expect(MADE_ERRORS.filter((code) => !codes.has(code))).toEqual([]);
    const elsewhere = [...file.cases, ...lockFile.cases, ...rotateFile.cases, ...peersFile.cases].flatMap((vector) =>
      "error" in vector ? [vector.error] : [],
    );
    expect(MADE_ERRORS.filter((code) => elsewhere.includes(code))).toEqual([]);
  });
});

// The vectors of change `server` (rules 363 to 369) are their own file too: its ten operations, and the three shared ones its cases also use.
const SERVER_OPERATIONS = [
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
];
// The codes the change adds to this spec's table, whose cases are in its own vector file.
const SERVER_ERRORS = [
  "wrong_env",
  "wrong_use",
  "server_changed",
  "server_moved",
  "wrong_server",
  "unproven_activation",
  "record_unsealed",
  "superseded_activation",
];
const serverFile = parseVectorFile(readFileSync(new URL(vectorFilePath("crypto-objects-server", 1), repoRoot), "utf8"), "crypto-objects-server", 1);

describe(`crypto-objects-server ${serverFile.version.major}.${serverFile.version.minor} vector file`, () => {
  test("names only its operations and the spec's error codes, and covers each operation with a case that succeeds", () => {
    const named = new Set(serverFile.cases.map((vector) => vector.operation));
    const succeeding = new Set(serverFile.cases.flatMap((vector) => ("error" in vector ? [] : [vector.operation])));
    const codes = new Set(serverFile.cases.flatMap((vector) => ("error" in vector ? [vector.error] : [])));
    expect([...named].filter((operation) => !SERVER_OPERATIONS.includes(operation))).toEqual([]);
    expect(SERVER_OPERATIONS.filter((operation) => !succeeding.has(operation))).toEqual([]);
    expect([...codes].filter((code) => !ERRORS.includes(code) && !SERVER_ERRORS.includes(code))).toEqual([]);
  });

  test("covers every code the change adds, and no other file's case names one", () => {
    const codes = new Set(serverFile.cases.flatMap((vector) => ("error" in vector ? [vector.error] : [])));
    expect(SERVER_ERRORS.filter((code) => !codes.has(code))).toEqual([]);
    const elsewhere = [...file.cases, ...lockFile.cases, ...rotateFile.cases, ...peersFile.cases, ...madeFile.cases].flatMap((vector) =>
      "error" in vector ? [vector.error] : [],
    );
    expect(SERVER_ERRORS.filter((code) => elsewhere.includes(code))).toEqual([]);
  });

  test("a refusal's report names a code of the table, a fingerprint only beside server_changed and an origin only beside wrong_origin", () => {
    const reports = serverFile.cases.flatMap((vector) => (vector.operation === "server_proof_refusal" && "expected" in vector ? [vector.expected] : []));
    expect(reports.some((report) => report.names().includes("fingerprint")) && reports.some((report) => report.names().includes("origin"))).toBe(true);
    for (const report of reports) {
      const code = report.text("code");
      expect([...ERRORS, ...SERVER_ERRORS]).toContain(code);
      const allowed = ["code", ...(code === "server_changed" ? ["fingerprint"] : []), ...(code === "wrong_origin" ? ["origin"] : [])];
      expect(report.names().filter((name) => !allowed.includes(name))).toEqual([]);
    }
  });
});

// The vectors of change `talk` (rules 371 to 383) are their own file too: its twenty-one operations, the two of change `web-talk` (rule 389), and
// the eight shared ones its cases also use.
const TALK_OPERATIONS = [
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
];
// The codes the change adds, whose cases are in its own vector file.
const TALK_ERRORS = ["card_conflict", "held_broken", "wrong_chat", "entry_broken", "card_void"];
const talkFile = parseVectorFile(readFileSync(new URL(vectorFilePath("crypto-objects-talk", 1), repoRoot), "utf8"), "crypto-objects-talk", 1);

describe(`crypto-objects-talk ${talkFile.version.major}.${talkFile.version.minor} vector file`, () => {
  test("names only its operations and the spec's error codes, and covers each operation with a case that succeeds", () => {
    const named = new Set(talkFile.cases.map((vector) => vector.operation));
    const succeeding = new Set(talkFile.cases.flatMap((vector) => ("error" in vector ? [] : [vector.operation])));
    const codes = new Set(talkFile.cases.flatMap((vector) => ("error" in vector ? [vector.error] : [])));
    const known = [...ERRORS, ...ROTATE_ERRORS, ...PEERS_ERRORS, ...TALK_ERRORS];
    expect([...named].filter((operation) => !TALK_OPERATIONS.includes(operation))).toEqual([]);
    expect(TALK_OPERATIONS.filter((operation) => !succeeding.has(operation))).toEqual([]);
    expect([...codes].filter((code) => !known.includes(code))).toEqual([]);
  });

  test("covers the codes the change adds, and no other file's case names one", () => {
    const codes = new Set(talkFile.cases.flatMap((vector) => ("error" in vector ? [vector.error] : [])));
    expect(TALK_ERRORS.filter((code) => !codes.has(code))).toEqual([]);
    const files = [file, lockFile, rotateFile, peersFile, madeFile, serverFile];
    const elsewhere = files.flatMap((other) => other.cases).flatMap((vector) => ("error" in vector ? [vector.error] : []));
    expect(TALK_ERRORS.filter((code) => elsewhere.includes(code))).toEqual([]);
  });
});

// The vectors of change `groups` (rules 384 to 388) are their own file too: its seven operations, and the ten shared ones its cases also use.
const GROUPS_OPERATIONS = [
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
];
// The codes the change adds, whose cases are in its own vector file.
const GROUPS_ERRORS = ["not_allowed", "group_full", "wrong_name"];
const groupsFile = parseVectorFile(readFileSync(new URL(vectorFilePath("crypto-objects-groups", 1), repoRoot), "utf8"), "crypto-objects-groups", 1);

describe(`crypto-objects-groups ${groupsFile.version.major}.${groupsFile.version.minor} vector file`, () => {
  test("names only its operations and the spec's error codes, and covers each operation with a case that succeeds", () => {
    const named = new Set(groupsFile.cases.map((vector) => vector.operation));
    const succeeding = new Set(groupsFile.cases.flatMap((vector) => ("error" in vector ? [] : [vector.operation])));
    const codes = new Set(groupsFile.cases.flatMap((vector) => ("error" in vector ? [vector.error] : [])));
    const known = [...ERRORS, ...ROTATE_ERRORS, ...PEERS_ERRORS, ...TALK_ERRORS, ...GROUPS_ERRORS];
    expect([...named].filter((operation) => !GROUPS_OPERATIONS.includes(operation))).toEqual([]);
    expect(GROUPS_OPERATIONS.filter((operation) => !succeeding.has(operation))).toEqual([]);
    expect([...codes].filter((code) => !known.includes(code))).toEqual([]);
  });

  test("covers the codes the change adds, and no other file's case names one", () => {
    const codes = new Set(groupsFile.cases.flatMap((vector) => ("error" in vector ? [vector.error] : [])));
    expect(GROUPS_ERRORS.filter((code) => !codes.has(code))).toEqual([]);
    const files = [file, lockFile, rotateFile, peersFile, madeFile, serverFile, talkFile];
    const elsewhere = files.flatMap((other) => other.cases).flatMap((vector) => ("error" in vector ? [vector.error] : []));
    expect(GROUPS_ERRORS.filter((code) => elsewhere.includes(code))).toEqual([]);
  });
});
