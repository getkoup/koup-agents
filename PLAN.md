# Working list (approved 2026-12-22)
Rule for all of it: behaviour goes into code and tools. No strict rules in the bots' instructions.

## Build (branch `bots-ui`, a commit after each)
- [x] Design, one chat per bot, app connections through Hermes
- [x] Messages between bots and people
- [x] Files in those messages
- [x] Self-check: a bot notices its own failed work, tries once to fix it, and tells its manager if it cannot
- [x] Heartbeat: a bot wakes up by itself, looks after its job, and only writes when there is news
- [x] Group chat: several people and bots in one chat
- [x] Shorten the bots' instructions
- Not now: shared computer (last)

## Local deployment
- [x] Back up the local data, update `koup-app` (port 4500) to this branch, check it starts
- Not included: push, or merge into `main` (that would update the live server)

## Test like a person, with real AI and real apps
- [x] Own bot, shared bot, message to a bot, message to a person, file, group, schedule, heartbeat, broken schedule
- [x] Koup data, Meta (reading only), GHL, Windsor: ask normal questions and compare the numbers with the real database
- [x] Analytics page against the database
- [x] Computer and phone size

### Result (22 December 2026)
- Right against the live database: Meta spend and clicks (total, top 5, one client, 14 days, yesterday), Google spend, bookings, revenue, GHL contacts. Windsor and live GHL gave the same as Koup or the source.
- Analytics tokens are the same as what Hermes counted, for all 5 accounts used.
- Found and fixed: a bot in a group asked another bot outside the group; a failed schedule showed lines of Python; a long file name squeezed its badge.
- Not tested: a change in the real Meta, WhatsApp, a real phone, a check-in at its own hour.
- A bot cannot change the model of a schedule. It did the missing work, and Koup told the owner after the second failure.

## Independent review (23 December 2026)
- [x] Fixed: 19 of the 20 bugs that were reproduced, and three improvements (unsent text is kept, an admin can set a new password, the card for turning something on in Meta shows its daily budget).
- Left as it is, decided by the founder: in a group, a bot that is not shared with a person can be reached through another bot.
- For the first test with the real Meta: finished campaigns in the total, ad accounts with different currencies, and turning something on against the maximum.
