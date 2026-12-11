# The apps, skills and souls installed on your Sylo, listed and read by a device

- **PR:** #3136
- **Rules:** 1087, 1088 and 1089 added; capability `pod_bundles` (`CAPS`), no new minor
- **Deep-gated:** yes

A pod bundle is an app, a skill or a soul installed on the person's Sylo (the bundle standard, `docs/specs/bundle/v1.md`). Your Sylo tells every device that speaks `pod_bundles` the whole list with
`bundles`: for each item its id, kind, title, subtitle, where it came from, version, hash, whether it came from outside the person's own words, and for an app the place it was added at. A device
reads an item's files with `bundle_get` and checks them against the hash it was told; it takes an item out with `bundle_remove`. The answer to `bundle_get` is `bundle_data`, one frame for each part of
each file (65536 bytes a part, in base64url), or `missing`. A connection that does not say `pod_bundles` is sent none of these and is refused the two it would send as `unknown_frame`.
Everything is lab only: a Sylo whose mode does not offer bundles tells `on: false` with no items, and answers `bundle_get` with `missing` and changes nothing on `bundle_remove`.

A pod app's screen reaches the pod through the same capability (rules 1088 and 1089): the device forwards each call of the app API with `app_call` and is answered by `app_result`, and the grants the person gave
are written by `app_grant` from a full device alone and told back with `app_grants`. Nothing else is added to the wire: no new capability, no new minor.

Amended in place by the pod bundles' personal-data slice (lab only, deep-gated): rule 1089 lets `app_grant` and `app_grants` carry `folders`, the Drive folders a `drive.read` or `drive.write` grant is limited
to. It rides the same capability: no new capability, no new minor, and no store build speaks `pod_bundles`.

Amended in place by the pod apps' detail page (lab only): rule 1088 adds `app_activity_list` and `app_activity`, what an app called lately (method, time and outcome; never content), for the app's detail page. Same capability: no new capability, no new minor, no new rule number.
