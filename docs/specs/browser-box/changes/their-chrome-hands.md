# The person's own Chrome looks, points, drags, hovers, goes forward, loads again and extracts as the cloud box does

- **PR:** #5773
- **Rules:** 184 (the sentence on the person's own Chrome amended in place); no new rule number, op, argument, code or frame, `hello.minor` unchanged

The extension in the person's own Chrome runs the box's driver over `chrome.debugger`, and that driver already carried out every op below. It listed
only part of them: `look` was carried out but not listed (so your Sylo never sent it), `click_at` was run only as a probe at the point its last call in
that window was refused `obscured` at, and `hover`, `forward`, `reload`, `drag`, `extract` and `look_part` were answered `unsupported`. A task in their
Chrome, the browser where they are signed in and the one a page that refuses the cloud browser goes on in, so had fewer hands than the same task in the
cloud box.

From this change the extension lists and runs `look` (rules 183 and 203, with `parts` and `ref`), `look_part`, `hover`, `forward`, `reload` (rule 200),
`click_at` and `drag` (rules 184 and 185) and `extract` (rule 198), each by the box's own code and with the box's own checks, refusals and answers:

- `look` takes its picture by the driver's one path, with the blackout of every text field that holds anything and of every card number, one-time code
  and token the page draws as text, before the first picture and checked again after the last; a page with a secret, or one that moved on, is refused
  as rule 183 says. A tab with a fill, a payment or a checkout pending is not pictured (`secret_field`), as in the cloud box (rule 181), and a window
  the person holds through a view is `person_active` (rule 158). A look taken in parts is kept by the extension, the newest four for two minutes each,
  with the window it is of, and `look_part` hands it out as rule 203 says.
- `extract` runs the box's one constant function in a world of its own, given the page's secret-class fields as nodes and the call's words as data, and
  writes its values masked and wiped and its rows within rule 198's caps.
- `click_at` without `probe`, and `drag`, are pressed and checked as rules 184 and 185 say. The probe-only rule and the extension's memory of the last
  refused point are gone.
- `reload` keeps rule 200's hold on a page a form brought (`resends_form`); a tab of the person's Chrome is one whose history the box did not see from
  its start, as rule 200 already says.

The extension's closed list of DevTools commands gains one, `Page.reload`, for `reload`. It is held to the floor as a navigation is (the tab's committed
address must be a public https one), and it is carried with no parameter: `scriptToEvaluateOnLoad` would run a script of the caller's in the page, and
`ignoreCache` is no part of the box's reload. Every other op above uses commands the list already held. As every command, it reaches only a tab of Sylo's
own (a tab group and a window Sylo made); a session of any other tab is refused before the guard sees it.

The box's settle on a page's own signals (change `eyes-and-hands`, rule 40) waits on the tab's requests and on a navigation its main frame was asked for.
The extension tells the driver of them with ids and a request's type alone: `Network.requestWillBeSent` and `Network.responseReceived` with `requestId`,
`type` and `frameId`, `Network.loadingFinished` and `Network.loadingFailed` with `requestId`, and `Page.frameRequestedNavigation`,
`Page.frameScheduledNavigation` and `Page.frameClearedScheduledNavigation` with `frameId`; never an address, a header, a body, an initiator or where a
navigation goes. The driver's `Network.enable` is answered by the extension itself (its own is on), and `Runtime.releaseObjectGroup`, which lets go of the
objects the driver named in a world of its own and changes nothing in the page, joins the closed list.

What stays the cloud box's: `keep` (rule 191: the key would have to cross to the person's computer), the downloads (`downloads`, `download_part`,
`download_end`: the commands spec, rule 140, keeps none for a task in their Chrome) and `read` (rule 64 reads in a browser context that holds no cookie,
storage or history, which a debugger attached to the person's tabs cannot make).
