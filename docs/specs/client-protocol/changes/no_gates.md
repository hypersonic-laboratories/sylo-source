# no_gates: a device learns its account runs with no gates

- **PR:** #3161

A device that is a local, preview or staging build names `no_gates` in `hello.caps`; a production build never does. The edge puts `no_gates` into a connection's
`welcome.caps` only where the account runs with no gates (the lab loop mode, which production refuses), and strips it from every other `welcome`. The device
holds it in memory for that connection alone and writes it nowhere.

While a connection has settled `no_gates`, the device answers a sign-in by itself (rule 593) at any level, level read or not, on any build, without the hour's,
the day's and the task's caps and without the kept times being read. Everything else in the rule stays: the person's own never-fill sites, the exact origin of the login,
the top frame of one site, the vault's keys open, a request this connection has named, a task its chat holds. A secret still goes from the device to the page
alone. Viewing a Vault password still asks for the passkey, and a card's number, expiry and code still ask for the approval.

Our own list of sites never filled (banks, brokerages, payment providers, crypto exchanges, password managers) is set aside on a device for that connection: a
login saved for such a site fills like any other, on its own exact site and nowhere else. The sites the person put on their own never-fill list stay.
