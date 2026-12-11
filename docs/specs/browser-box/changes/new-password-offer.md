# A fill offer says when its field takes a new password

- **PR:** #5446
- **Rules:** 210 and 211 added (no new op or code; `hello.minor` unchanged)
- **Deep-gated:** yes

The answer to `fill_offer` may carry `"new": true` when the field's `autocomplete` holds `new-password` or its form shows two or more password fields a person can use, so your Sylo can make a login for a sign-up
instead of asking a device for a saved one. The member is read from the field's attributes and the form's structure alone. An edge that reads no such member reads the offer as before; an offer without it is
as it was. The box image carries the change, so it takes effect when the image is released. The fill gate, the key gate and `USABLE_FIELD` are unchanged.
