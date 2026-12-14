# Agent settings

Use **Settings → My agent** to manage preferences and suggestions. Use **Settings → My specialists** to see what your agents can do. Owners and Admins see the directory under **Agents & skills**.

## Correct an answer in chat

1. Under the reply, choose **Correct answer**. In **What should change?**, enter “Start with the largest change and finish with one action.” Choose **Apply in this chat**. The original reply and any unsent draft stay in place. The correction can guide follow-ups in this chat with the same client scope.
2. On the revised reply, choose **Review for next time**. You can come back after a reload. If **Suggested wording** appears, choose it or **Your correction**. Otherwise the editor starts with your own words. Edit **Wording for next time** or close the dialog. Nothing is learned automatically.
3. Choose a private preference or a team proposal. The editors keep separate drafts.

- **Review private preference** opens **Private scope**. A single-client answer starts with that client only. Choose **All my chats** to apply the preference across your own chats in this workspace. Check the instructions before **Save privately**. Client instructions take priority when that client is selected.
- **Prepare team proposal** opens **Team review**. Check **Specialist** and **Proposed change**. Generated wording can still contain sensitive details. Remove personal and client information before **Submit for review**. The Owner sees your name and the proposal. Shared instructions change only after Owner approval.

Every answer you can see can be corrected, whichever agent wrote it, including Mira's own data answers. Separately, Mira or the Account Analyst may propose one lasting change after a correction. It waits in **Settings → Learning inbox** until someone who could make that change approves it. See [Corrections and learning](MIRA.md#corrections-and-learning).

Review depends on current access to the answer and its sources. A correction cannot grant permissions, approve work or change official metrics. You can still use **Correct this answer again (optional)** for a new revision in this chat.

**Client picker.** New chats start at **All my clients**. With that choice, naming a client in an ordinary question leaves the picker unchanged. If you already selected one client and the chat recognizes another permitted client in your question, choose **Keep current**, **Switch client** or **Cancel**. Cancelling keeps your draft and selection.

After the first message, the tab remembers only the selected client ID for your account and that chat. Reloading in the same tab restores it if you still have access. **All my clients** clears the choice. Check the picker in another tab or if the browser could not save the choice. With no saved choice, the picker defaults to **All my clients**. If the choice is unreadable or the client is unavailable, use **Choose scope** before sending. **View as** leaves your selection alone.

**DM shortcut.** Sending “Always show DM leads separately.” after an answer can also request a revision. Use **Review for next time** on the revised reply. As an opening message, the shortcut has no earlier answer to revise and may show **Remember privately or suggest to team** instead. If the lead source breakdown cannot be verified, ask about coverage before comparing totals.

## Choose who the change helps

| Goal | Where to start | What happens |
| --- | --- | --- |
| Change your agent’s name, response style or instructions | My preferences or `/teach` in chat | Compare the draft with saved instructions. Save for future questions or discard it. The name and style are workspace-wide personal defaults. |
| Remove or restore private instructions | My preferences → Private scope | Edit a line or clear the text and save. Under Private instruction history, preview one of up to 10 earlier versions and save it as a new version. A removal keeps the earlier wording in your history. |
| Improve a shared specialist | Team suggestions, **Suggest a change** in the directory or `/suggest` in chat | Choose a specialist you can use. The Owner receives your name and proposal. Leave out client and personal information. |
| Check a decision | Team suggestions → My suggestions | Refresh to see up to 30 of your submissions, pending first. Reviewed proposals show the decision, any note and the accepted version when available. |
| Review a proposal as Owner | Agents → Proposals | Edit the shared wording, choose **Review change**, then **Accept and save**. Declining leaves the agent unchanged. The author can see your review note. |
| Undo a shared change as Owner | Agents & skills → agent → Version history | Review the changes and warnings, then confirm the restore to create another version. Only direct edits that add skills have a separate skill approval step. |

Chat commands stage a draft in the current tab for up to one minute. Only an opaque reference goes in the link. The forms keep separate drafts while you switch between them. Shared proposals can change instructions only. Access, approvals and safety checks remain separate.

## Read the directory

- Members see enabled AI agents they can use. Admins and Owners see the workspace configuration, including disabled agents, people and automatic checks. Only AI agents count toward system and custom totals. The shared personal coordinator counts once.
- Each starting or running AI attempt counts as one instance. The Owner sees team totals. Other accounts see their own visible runs. These counts reveal no question text or client names.
- A skill available to you reflects your current level and any individual limits. Client access and action-specific checks still apply. Custom specialists need an explicit assignment for non-Owners.
- A transfer skill counts as available only when you have permission to use it and at least one eligible recipient. Image Ads and QC have built-in transfers. Client Liaison can transfer incoming client messages automatically. That route is unavailable for personal questions.
- The Owner manages shared rules in **Shared setup** and individual limits in **People & access**. **View as** is read-only and hides personal instructions and suggestion history.

## Integration checks

Use isolated examples for the [project board](PROJECT_BOARD.md) checks. See [Personal agents](PERSONAL_AGENTS.md) for the surrounding chat and access flows.

1. Compare Owner, Admin and restricted member counts on desktop and mobile. Check a disabled skill, an unassigned custom agent, simultaneous runs and the built-in handoffs. Try keyboard search and expand an agent. While a member has the directory open, grant and revoke a custom specialist without starting work. Verify Chat and Team suggestions follow the updated assignment.
2. In **View as**, verify there are no edit or coaching controls and no private instructions or suggestion history.
3. Stage a correction, compare and discard it. Save a second one. Check that an unsent team draft survives and that only the saved preference affects a future question.
4. Submit a separate proposal. Check the author’s pending state, the Owner’s preview and the accepted version. Verify the author can read the decision. As Owner, decline another proposal and review a restore. Confirm individual permissions are unchanged.
