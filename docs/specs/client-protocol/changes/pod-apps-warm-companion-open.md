# A browser that opens on an awake object is sent the registry too

- **PR:** #pending
- **Rules:** 1087 to 1090 clarified (the sync a companion on a connection that named `pod_apps_any_client` is told); no new rule number, no new frame, member or capability; deep-gated; lab only

The registry (`bundles`), the grants (`app_grants`) and the keys' and schedules' state ride the sync of a connection that said `pod_bundles` (and, for a browser's companion, `pod_apps_any_client`) however the connection opens: on the first open that wakes the object, and on an open that finds it already awake (another client keeps it up, the usual case). A warm open that sent only the transcript left a browser without the registry, so its app screens never opened.
A client that is a browser's companion and whose connection is not open (before the `welcome` of a page opened by its address, and on every reconnect) shows the app as loading; the refusal to open apps on a phone or computer is for a connection that is open and did not name the capability. A call the screen made that the connection dropped before it was answered, or made while it was down, is sent again once the connection reopens (its own timeout still ends it).
