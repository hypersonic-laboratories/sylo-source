# A sign-in attempt waits for the pod's fill instead of stopping for want of a device

- **PR:** #3249
- **Rules:** 1093 amended in place; no wire change, no capability
- **Deep-gated:** yes

With every device away the task's sign-in attempt stopped `no_device` (at Transcendence) or handed the task over (below it) as soon as it saw that no device was connected, before the pod's answer (rule 1093) could reach the request, so a login set "On its own" never filled away. The attempt now asks the request whether the pod took it (`SignIns.podTry`) where no device can say what it does, and waits for that fill as for a device's; where the pod did not take it nothing changes. Lab only, as the pod is.
