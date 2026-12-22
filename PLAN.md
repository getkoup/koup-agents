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
- [ ] Back up the local data, update `koup-app` (port 4500) to this branch, check it starts
- Not included: push, or merge into `main` (that would update the live server)

## Test like a person, with real AI and real apps
- [ ] Own bot, shared bot, message to a bot, message to a person, file, group, schedule, heartbeat, broken schedule
- [ ] Koup data, Meta (reading only), GHL, Windsor: ask normal questions and compare the numbers with the real database
- [ ] Analytics page against the database
- [ ] Computer and phone size
