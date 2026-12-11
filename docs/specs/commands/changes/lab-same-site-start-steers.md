# In lab, a start on a site a task of the chat already works on steers that task

- **Rules:** amends the lab change `lab-job-on-one-site-is-one-browser-task`; no new rule number, flag, wire member or capability

In lab (`oneTaskPerSite`), `sylo task start` on a site a going task of this chat already works on is no longer refused with `not_allowed`: the start's brief goes to that task as `sylo task steer` gives it, and the answer begins `Given to <title>, which already works on <site>.`. When the start named `--in chrome` and the going task works in Sylo's browser, the steer begins `Go on in their Chrome: open the page there with sylo browser open --in chrome.`. `--alongside` still starts a second task. The default mode has no such guard and is unchanged.
