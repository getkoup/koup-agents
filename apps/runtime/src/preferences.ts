import type { Persona, PreferenceHistory } from '@koup-agents/contracts';
import { z } from 'zod';
import { audit } from './audit.ts';
import type { Q } from './db.ts';
import { conflict, forbidden, isoReq, notFound, type Row } from './util.ts';

const instructions = z.string().trim().max(4000);
const profile = z.object({
  name: z.string().trim().min(1).max(40),
  style: z.enum(['Balanced', 'Detailed', 'Concise']),
  instructions,
}).strict();
const expected = z.object({
  userId: z.string().uuid(), clientId: z.string().uuid().nullable(), version: z.number().int().nonnegative(),
}).strict();

// The original full persona edit remains valid. Inline edits can only change
// the chosen instructions and must match the identity and version on screen.
export const preferenceEdit = z.union([
  profile.extend({ expected: expected.extend({ clientId: z.null() }).optional() }),
  z.object({ instructions, expected }).strict(),
]);

// A roster or a mentioned name is not a selected client. Read this directly
// for the authorized question, never through a card payload or a tool.
export async function clientPreference(q: Q, card: Row) {
  if (!card.client_id || !card.conversation_id || !card.interactive ||
      card.kind !== 'question' || card.origin !== 'user' || card.input?.intent === 'assign') return;
  const [row] = await q<{ version: number; instructions: string }[]>`
    select r.version, r.instructions from app.card c join app.preference_revision r
      on r.user_id=c.acting_user_id and r.client_id=c.client_id
    where c.id=${card.id} and c.acting_user_id=${card.acting_user_id}
      and c.client_id=${card.client_id} and c.conversation_id=${card.conversation_id}
      and app_private.card_access_ok(c) and app_private.conversation_visible(c.acting_user_id,c.conversation_id)
    order by r.version desc limit 1`;
  return row;
}

export async function preferenceHistory(q: Q, userId: string, clientId: string | null): Promise<PreferenceHistory> {
  const rows = await q`
    select u.persona_name, u.persona_style, u.persona_instructions, r.version, r.instructions, r.created_at
    from app.app_user u left join app.preference_revision r on r.user_id=u.id
      and r.client_id is not distinct from ${clientId}::uuid
    where u.id=${userId} and u.active and (${clientId}::uuid is null or exists(
      select from app.user_client_access where user_id=u.id and client_id=${clientId}))
    order by r.version desc limit 11`;
  const current = rows[0];
  if (!current) throw notFound('These preferences are unavailable.');
  return {
    userId, clientId, version: current.version ?? 0,
    persona: {
      name: current.persona_name, style: current.persona_style,
      instructions: clientId ? current.instructions ?? '' : current.persona_instructions,
    },
    previous: rows.slice(1).map(row => ({
      version: row.version, instructions: row.instructions, createdAt: isoReq(row.created_at),
    })),
  };
}

export async function savePreference(tx: Q, userId: string, edit: z.infer<typeof preferenceEdit>) {
  const clientId = edit.expected?.clientId ?? null;
  if (edit.expected && edit.expected.userId !== userId) throw forbidden('Your account changed. Reopen preferences.');
  // Serialize the first edit too, including an existing pre-history persona.
  await tx`select id from app.app_user where id=${userId} for update`;
  const before = await preferenceHistory(tx, userId, clientId);
  if (edit.expected && edit.expected.version !== before.version) {
    throw conflict('Preferences changed in another tab. Reopen to compare before saving.');
  }
  const persona: Persona = {
    name: 'name' in edit ? edit.name : before.persona.name,
    style: 'style' in edit ? edit.style : before.persona.style,
    instructions: edit.instructions,
  };
  if (persona.instructions !== before.persona.instructions || persona.name !== before.persona.name || persona.style !== before.persona.style) {
    if (!before.version) {
      await tx`insert into app.preference_revision(user_id,client_id,version,instructions)
        values (${userId},${clientId},0,${before.persona.instructions})`;
    }
    await tx`insert into app.preference_revision(user_id,client_id,version,instructions)
      values (${userId},${clientId},${before.version + 1},${persona.instructions})`;
  }
  if (!clientId) {
    await tx`update app.app_user set persona_name=${persona.name},persona_style=${persona.style},
      persona_instructions=${persona.instructions} where id=${userId}`;
  }
  await audit(tx, { actorKind:'user', actorUserId:userId, action:'persona_update', targetType:'user',
    targetId:userId, clientId, outcome:'allowed' });
  return edit.expected ? preferenceHistory(tx, userId, clientId) : persona;
}
