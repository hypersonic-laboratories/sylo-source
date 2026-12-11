# Your Sylo makes a login on a sign-up, and a device adopts it into the Vault

- **PR:** #5446
- **Rules:** 1164 to 1167 added; 1091 to 1093 amended in place; capability `pod_made` (`CAPS`), no new minor
- **Deep-gated:** yes

Lab only. A browser task that makes an account used to be routed to "fill a saved login from a device", and none existed. Where the mode keeps pod copies, the pod now makes the login itself (rule 1164): at a
password field the box says takes a new password, the crypto core draws the password and returns it only inside two seals, the copy the pod keeps and the fill for the box. The login is a pod copy with `made`
set, which a device never loses: a drop leaves it, and a device's put of the item replaces it (rule 1167).

A device that speaks `pod_made` is told `makes: true` on `pod_logins` and which entries are `made` (rule 1165), and fetches a made login with `pod_login_get`, answered by `pod_login_copy` (rule 1166), so a later
app can adopt it into the Vault. A connection that does not speak the capability sees none of it: the two members are lowered away, the two frames are `unknown_frame`, and a refusal `not_made` is never sent to it.
The edge asks `logins` of every browser task where the mode makes, so a device names the scope in the intents it signs while `makes` is true (rule 1093 amended).

The caps are 3 made logins a run and 20 a day for the account, and one made login for each site in a run; the confirm field of a form fills that login and a new field is never filled from a saved one. The log
holds codes and counts, and no frame, line or result holds a password, a username or an address.
