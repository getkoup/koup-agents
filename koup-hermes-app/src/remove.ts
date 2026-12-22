import { type Artifact, deleteArtifact } from "./artifacts.ts";
import { all, audit, db, one, run, type Chat, type Mcp, type User } from "./db.ts";
import { deleteProfile, hermes, HermesError } from "./hermes.ts";
import { connectedProfiles, liveRuns, publish } from "./live.ts";
import { forgetHome } from "./hermes-apps.ts";
import { disconnect } from "./outbound.ts";
import { getUser, stopRun } from "./runs.ts";
import { aloneIn, deleteGroup } from "./groups.ts";
import { count } from "./usage.ts";

const going = new Set<string>();
/**
 * Deletes a person for good: chats, memory, files, schedules and their Hermes profile.
 * What other people use goes to the owner. The lists of uploads and tokens keep the name.
 * When a step fails, the person stays in the list, turned off, and deleting again goes on from there.
 */
export async function deletePerson(by: User, target: User) {
  if (going.has(target.id)) throw new HermesError("This person is already being deleted.", 409);
  going.add(target.id);
  try {
    run("UPDATE users SET active = 0 WHERE id = ?", target.id);
    run("DELETE FROM logins WHERE user_id = ?", target.id);
    publish(target.id, { type: "chats" });
    await stopAll(target);
    // Their private chats with agents are kept by Hermes in the profile of each agent.
    for (const chat of all<Chat>("SELECT * FROM chats WHERE person_id = ?", target.id))
      try { await hermes(getUser(chat.user_id)!, `/api/sessions/${chat.id}`, { method: "DELETE" }); } catch (error) { if (!(error instanceof HermesError && error.status === 404)) throw error; }
    for (const group of aloneIn(target)) await deleteGroup(group);
    try { count(target); } catch (error) { console.warn(`tokens of ${target.profile}: ${(error as Error).message}`); }
    db.transaction(() => handOver(target))();
    await deleteProfile(target);
    for (const mcp of all<Mcp>("SELECT * FROM mcps WHERE owner_id = ?", target.id)) await disconnect(mcp).catch((error) => console.warn(`sign-out of ${mcp.name}: ${(error as Error).message}`));
    forgetHome(target.id);
    // Everything else that belongs to them goes with this row.
    run("DELETE FROM users WHERE id = ?", target.id);
    connectedProfiles.delete(target.id);
    audit(by.id, "person_deleted", { id: target.id, name: target.name, email: target.email });
  } finally { going.delete(target.id); }
}

/** Stops their own answers and those of agents in their private chats, and waits until nothing writes any more. */
async function stopAll(target: User) {
  const theirs = () => [...liveRuns.values()].filter((live) => live.userId === target.id || one<Chat>("SELECT * FROM chats WHERE id = ?", live.chatId)?.person_id === target.id);
  for (const live of theirs()) await stopRun(getUser(live.userId)!, live.chatId).catch(() => {});
  for (let i = 0; i < 100 && theirs().length; i++) await Bun.sleep(200);
  if (theirs().length) throw new HermesError("Their agent is still working. They are turned off now. Try to delete them again in a minute.", 409);
}

function handOver(target: User) {
  const owner = one<User>("SELECT * FROM users WHERE role = 'owner'")!, { id, name } = target;
  run("INSERT OR REPLACE INTO gone (id, name) VALUES (?, ?)", id, name);
  // The name of whoever made a version comes from the account, so it is written down before the account goes.
  run("UPDATE artifact_versions SET asked = ?2 WHERE asked IS NULL AND (by_id = ?1 OR (by_id IS NULL AND artifact_id IN (SELECT id FROM artifacts WHERE user_id = ?1)))", id, name);
  run("DELETE FROM artifact_messages WHERE user_id = ?", id);
  for (const made of all<Artifact>("SELECT a.* FROM artifacts a LEFT JOIN chats c ON c.id = a.chat_id WHERE a.user_id = ?1 OR COALESCE(c.person_id, a.person_id) = ?1", id)) {
    if (!one("SELECT 1 AS found FROM artifact_people WHERE artifact_id = ? AND user_id <> ?", made.id, id)) { deleteArtifact(made.id); continue; }
    if (made.user_id === id) run("UPDATE artifacts SET user_id = ?, person_id = NULL, chat_id = NULL WHERE id = ?", owner.id, made.id);
    else run("UPDATE artifacts SET person_id = ?, chat_id = NULL WHERE id = ?", owner.id, made.id);
    run("DELETE FROM artifact_people WHERE artifact_id = ? AND user_id = ?", made.id, owner.id);
  }
  run("DELETE FROM bot_people WHERE user_id = ? AND bot_id IN (SELECT user_id FROM bots WHERE made_by = ?)", owner.id, id);
  run("UPDATE bots SET made_by = ? WHERE made_by = ?", owner.id, id);
  run("UPDATE schedules SET chat_id = NULL WHERE chat_id IN (SELECT id FROM chats WHERE person_id = ?)", id);
  run("DELETE FROM chats WHERE person_id = ?", id);
  run("DELETE FROM delivered WHERE source LIKE ?", `${id}/%`);
}
