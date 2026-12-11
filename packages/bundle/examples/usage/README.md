# Usage

Shows every HyperRouter account's 5-hour and 7-day use and when each window resets. It asks your Mac for `http://127.0.0.1:4317/api/profiles`
(HyperRouter's local status) through `host.fetch`, once on open and every 30 seconds while it is on screen. When HyperRouter is not running it
says so.
