// A test key made for these tests alone with `gpg --quick-gen-key "Sylo Test Release Signing <release@example.com>" ed25519 cert`, plus a
// signing subkey: public, and signing nothing anyone uses. `gpg --fingerprint` prints the fingerprint below for it.
// biome-ignore lint/security/noSecrets: a public key's fingerprint.
export const TEST_FINGERPRINT = "148B4DB73FD0E479F590B4EC03822F162BE35B0B";

export const TEST_KEY_ARMORED = `-----BEGIN PGP PUBLIC KEY BLOCK-----

mDMEatrOWhYJKwYBBAHaRw8BAQdAqQQbc6Nl4GSrWMlF5b7SygU9UlLztgLT0uHc
GzS+/ta0L1N5bG8gVGVzdCBSZWxlYXNlIFNpZ25pbmcgPHJlbGVhc2VAZXhhbXBs
ZS5jb20+iK8EExYKAFcWIQQUi023P9DkefWQtOwDgi8WK+NbCwUCatrOWhsUgAAA
AAAEAA5tYW51MiwyLjUrMS4xMiwwLDMCGwEFCwkIBwICIgIGFQoJCAsCBBYCAwEC
HgcCF4AACgkQA4IvFivjWwuc/wEA9LSmrWoTafkq8E7qa8jJZzaRiGQxvfRudxRz
ipImjzgA/0EooCArwxza+2sgS2g/w5wBaw2zepMnOkvDWzn06p8KuDMEatrOXBYJ
KwYBBAHaRw8BAQdAt9D3c5IeslLdYRY73kzjQFZbLIWaUYxTslNIw7cD6N+JAQsE
GBYKADwWIQQUi023P9DkefWQtOwDgi8WK+NbCwUCatrOXBsUgAAAAAAEAA5tYW51
MiwyLjUrMS4xMiwwLDMCGwIAgQkQA4IvFivjWwt2IAQZFgoAHRYhBGIlhaDx2cR+
TcPkDXmPLAWi3JoiBQJq2s5cAAoJEHmPLAWi3Joi7QIBAKTMC5qzOnxZAfTyw/IG
Tgc57eBgdo0P1GO1ratJmQd5AQC4d5vbwhAJs17X7vhRmxGFzQk8E9BapELK/yZ3
0OrlBxDiAP9AVoL/+hZpSD4fWkjlNKLFl+xPyGjNQW+bCDW6uhgy1AD7BooLoylq
yCDh9lBbEIaMIz/MmThE/xqFvQUm1azh+AA=
=DPj/
-----END PGP PUBLIC KEY BLOCK-----`;
