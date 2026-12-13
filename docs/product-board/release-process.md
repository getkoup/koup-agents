# Local release process

Keep each batch to **at most four features**. The coordinator only delegates, monitors progress and communicates results. The tracker keeps [the record for each candidate](progress.md) separate from earlier results.

1. **Prepare one candidate.** Feature owners implement and check their changes. The integrator combines them, records the exact commit and reports compilation and build results separately from tests.
2. **Try it as a user.** The founder delegated hands-on checks to a separate Fable tester. Fable uses the T3 browser on desktop and phone in the relevant user roles. Record visual and functional results separately. A correct answer can still be unreadable on a phone. Fable reports objections with steps, expected behavior and what happened. The founder need not repeat the clicks.
3. **Review the exact commit.** Assign one independent Astra release reviewer to each candidate. The reviewer must be separate from the implementers, integrator and Fable tester. The reviewer checks the changes, evidence and objections and gives a verdict for that commit.
4. **Resolve objections.** Send failures to the feature owner or integrator. The integrator supplies a new candidate. Rerun affected checks, including Fable’s scenarios where relevant. Obtain a fresh independent review of the exact changes since the previous candidate. Approval never carries forward automatically.
5. **Merge locally.** Only the assigned reviewer may merge the exact approved commit into local `main` after all required checks pass. If the commit changes, repeat the checks and review above. No push, publication or deployment.

Use **pending** when a result is outstanding. Use **blocked** when a specific failure or obstacle stops progress. Name the owner and next action in either case and describe any blocker. Track **merged**, **tagged** and **running** separately using the local `main` commit, the tag and its target, and the revision observed in the running app.
