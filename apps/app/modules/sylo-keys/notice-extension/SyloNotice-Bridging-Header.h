// The crypto core's C functions for the notification extension (crypto/mobile/src/notice.rs and alert.rs), from the same static library the app
// links (SyloCryptoMobile.xcframework). The extension's Swift (NoticeOpener.swift, AlertOpener.swift) is their only caller.
#include <stddef.h>
#include <stdint.h>

typedef struct SyloNoticeOpener SyloNoticeOpener;

/// Begins opening with the sealed notice keys: writes the point to ask the extension's key about (65 bytes) to `point`; null when the bytes
/// aren't a sealed item.
SyloNoticeOpener *_Nullable sylo_notice_request(const uint8_t *_Nullable sealed, size_t sealed_len, uint8_t *_Nullable point);

/// Opens the notice with the key's answer: 0 with its JSON in `out` and its length in `out_len`, 1 when it doesn't open, 2 for a call that
/// broke the contract. Takes `opener` in every case.
int32_t sylo_notice_open(SyloNoticeOpener *_Nullable opener, const uint8_t *_Nullable shared, size_t shared_len, const uint8_t *_Nullable id,
                         size_t id_len, const uint8_t *_Nullable envelope, size_t envelope_len, uint64_t now, uint8_t *_Nullable out,
                         size_t out_cap, size_t *_Nullable out_len);

/// Drops an opener that won't be opened.
void sylo_notice_free(SyloNoticeOpener *_Nullable opener);

typedef struct SyloAlertOpener SyloAlertOpener;

/// Begins opening a chat's alert with the sealed alert keys: writes the point to ask the alert key about (65 bytes) to `point`; null when the bytes
/// aren't a sealed item.
SyloAlertOpener *_Nullable sylo_alert_request(const uint8_t *_Nullable sealed, size_t sealed_len, uint8_t *_Nullable point);

/// Opens the alert with the key's answer: 0 with the JSON of what it says in `out` and its length in `out_len`, 1 when it doesn't open or the core
/// refuses it, 2 for a call that broke the contract. Takes `opener` in every case.
int32_t sylo_alert_open(SyloAlertOpener *_Nullable opener, const uint8_t *_Nullable shared, size_t shared_len, const uint8_t *_Nullable alert,
                        size_t alert_len, uint64_t now, uint8_t *_Nullable out, size_t out_cap, size_t *_Nullable out_len);

/// Drops an opener that won't be opened.
void sylo_alert_free(SyloAlertOpener *_Nullable opener);
