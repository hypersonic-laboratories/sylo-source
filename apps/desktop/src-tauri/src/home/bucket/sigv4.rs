//! AWS Signature Version 4 for S3, with the system's hash (`ring`) and nothing else. Signs a request whose payload hash is the real one (`x-amz-content-sha256`),
//! so a bucket's company, or anything between, can't be handed a different body under the same signature.
//!
//! The functions take the key as text for the one call and keep nothing; only `store::Signer` holds one, and it never shows it.

use ring::{digest, hmac};
use zeroize::Zeroizing;

/// The hash of nothing, as a bucket wants it for a request with no body.
pub const EMPTY_SHA256: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

const ALGORITHM: &str = "AWS4-HMAC-SHA256";

/// One request to sign.
pub struct Parts<'a> {
    pub method: &'a str,
    /// The path, already encoded (`encode_path`).
    pub path: &'a str,
    /// The query, already canonical (names and values encoded, sorted); empty for none.
    pub query: &'a str,
    /// The headers the request carries besides the ones `sign` adds, `(lowercase name, value)`. `host` is among them.
    pub headers: &'a [(&'a str, &'a str)],
    pub payload_sha256: &'a str,
    pub region: &'a str,
    /// Seconds since 1970.
    pub now: u64,
}

/// The headers `sign` adds to a request: `x-amz-content-sha256`, `x-amz-date` and `authorization`.
pub struct Signed {
    pub amz_date: String,
    pub authorization: String,
}

pub fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut out, byte| {
        let _ = write!(out, "{byte:02x}");
        out
    })
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex(digest::digest(&digest::SHA256, bytes).as_ref())
}

fn mac(key: &[u8], data: &[u8]) -> Vec<u8> {
    hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, key), data).as_ref().to_vec()
}

/// `20130524T000000Z` and `20130524` for `now`.
pub fn stamps(now: u64) -> (String, String) {
    let (days, rest) = (now / 86_400, now % 86_400);
    // Civil date from days since 1970 (Howard Hinnant's algorithm).
    let z = i64::try_from(days).unwrap_or(0) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    let date = format!("{year:04}{month:02}{day:02}");
    (format!("{date}T{:02}{:02}{:02}Z", rest / 3600, rest % 3600 / 60, rest % 60), date)
}

/// A path as the canonical request wants it: each byte but `A-Za-z0-9-._~` and the slash as `%XX`.
pub fn encode_path(path: &str) -> String {
    use std::fmt::Write as _;
    path.bytes().fold(String::with_capacity(path.len()), |mut out, byte| {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~' | b'/') {
            out.push(char::from(byte));
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
        out
    })
}

/// The signature, and the `;` list of the headers it covers, of a request whose `headers` (lowercase names, `x-amz-content-sha256` and `x-amz-date` among
/// them) are all signed. What `sign` computes, and what a service that checks a request computes the same way.
pub fn signature(secret: &str, region: &str, amz_date: &str, request: (&str, &str, &str), headers: &[(&str, &str)], payload_sha256: &str) -> (String, String) {
    let (method, path, query) = request;
    let date = amz_date.get(..8).unwrap_or_default();
    let mut headers: Vec<(&str, &str)> = headers.to_vec();
    headers.sort_by(|left, right| left.0.cmp(right.0));
    let signed_headers = headers.iter().map(|(name, _)| *name).collect::<Vec<_>>().join(";");
    let mut canonical = format!("{method}\n{path}\n{query}\n");
    for (name, value) in &headers {
        canonical.push_str(name);
        canonical.push(':');
        canonical.push_str(value.trim());
        canonical.push('\n');
    }
    canonical.push('\n');
    canonical.push_str(&signed_headers);
    canonical.push('\n');
    canonical.push_str(payload_sha256);
    let scope = format!("{date}/{region}/s3/aws4_request");
    let to_sign = format!("{ALGORITHM}\n{amz_date}\n{scope}\n{}", sha256_hex(canonical.as_bytes()));
    let first = Zeroizing::new([b"AWS4".as_slice(), secret.as_bytes()].concat());
    let key = Zeroizing::new(mac(&mac(&mac(&mac(&first, date.as_bytes()), region.as_bytes()), b"s3"), b"aws4_request"));
    (hex(&mac(&key, to_sign.as_bytes())), signed_headers)
}

/// Signs `parts` for the S3 service with the key `id` and `secret`.
pub fn sign(id: &str, secret: &str, parts: &Parts<'_>) -> Signed {
    let (amz_date, date) = stamps(parts.now);
    let mut headers: Vec<(&str, &str)> = parts.headers.to_vec();
    headers.push(("x-amz-content-sha256", parts.payload_sha256));
    headers.push(("x-amz-date", &amz_date));
    let (signature, signed_headers) = signature(secret, parts.region, &amz_date, (parts.method, parts.path, parts.query), &headers, parts.payload_sha256);
    let scope = format!("{date}/{}/s3/aws4_request", parts.region);
    Signed { amz_date, authorization: format!("{ALGORITHM} Credential={id}/{scope}, SignedHeaders={signed_headers}, Signature={signature}") }
}

#[cfg(test)]
mod tests {
    use super::{EMPTY_SHA256, Parts, encode_path, sha256_hex, sign, stamps};

    // AWS's published example key and the signatures it gives (the S3 API reference, "Signature Calculations for the Authorization Header"): values that
    // sign nothing of ours.
    const ID: &str = "AKIAIOSFODNN7EXAMPLE";
    const SECRET: &str = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
    const HOST: &str = "examplebucket.s3.amazonaws.com";
    /// 2013-05-24T00:00:00Z.
    const NOW: u64 = 1_369_353_600;

    #[test]
    fn signs_awss_get_object_example() {
        let signed = sign(
            ID,
            SECRET,
            &Parts {
                method: "GET",
                path: "/test.txt",
                query: "",
                headers: &[("host", HOST), ("range", "bytes=0-9")],
                payload_sha256: EMPTY_SHA256,
                region: "us-east-1",
                now: NOW,
            },
        );
        assert_eq!(
            signed.authorization,
            "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, \
             Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"
        );
        assert_eq!(signed.amz_date, "20130524T000000Z");
    }

    #[test]
    fn signs_awss_put_object_example() {
        let payload = sha256_hex(b"Welcome to Amazon S3.");
        let signed = sign(
            ID,
            SECRET,
            &Parts {
                method: "PUT",
                path: &encode_path("/test$file.text"),
                query: "",
                headers: &[("date", "Fri, 24 May 2013 00:00:00 GMT"), ("host", HOST), ("x-amz-storage-class", "REDUCED_REDUNDANCY")],
                payload_sha256: &payload,
                region: "us-east-1",
                now: NOW,
            },
        );
        assert!(signed.authorization.ends_with("Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd"), "{}", signed.authorization);
    }

    #[test]
    fn signs_awss_lifecycle_and_list_examples() {
        let lifecycle = sign(
            ID,
            SECRET,
            &Parts { method: "GET", path: "/", query: "lifecycle=", headers: &[("host", HOST)], payload_sha256: EMPTY_SHA256, region: "us-east-1", now: NOW },
        );
        assert!(lifecycle.authorization.ends_with("Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543"));
        let list = sign(
            ID,
            SECRET,
            &Parts {
                method: "GET",
                path: "/",
                query: "max-keys=2&prefix=J",
                headers: &[("host", HOST)],
                payload_sha256: EMPTY_SHA256,
                region: "us-east-1",
                now: NOW,
            },
        );
        assert!(list.authorization.ends_with("Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7"));
    }

    #[test]
    fn stamps_are_utc_and_cross_leap_days() {
        assert_eq!(stamps(0), ("19700101T000000Z".into(), "19700101".into()));
        assert_eq!(stamps(NOW).1, "20130524");
        assert_eq!(stamps(951_782_400).1, "20000229", "a leap day of a century year");
        assert_eq!(stamps(1_709_251_199), ("20240229T235959Z".into(), "20240229".into()));
        assert_eq!(stamps(4_102_444_800).1, "21000101");
    }

    #[test]
    fn a_path_keeps_only_unreserved_bytes_and_slashes() {
        assert_eq!(encode_path("/volumes/sylo/a-b_c.d~e"), "/volumes/sylo/a-b_c.d~e");
        assert_eq!(encode_path("/a b/$"), "/a%20b/%24");
    }
}
