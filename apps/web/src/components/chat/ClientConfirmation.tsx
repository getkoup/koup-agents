'use client';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { Button, Modal, Select } from '../ui';
import type { ClientQuestion } from './turnScope';

type Pending = ClientQuestion & { finish: (id: string | null) => void };

export function useClientConfirmation(userId: string, disabled: boolean) {
  const [pending, setPending] = useState<Pending | null>(null);
  const active = useRef(false);
  const resolve = useRef<Pending['finish'] | null>(null);
  useLayoutEffect(() => {
    active.current = !disabled;
    return () => { active.current = false; resolve.current?.(null); };
  }, [disabled]);

  const confirm = useCallback(async (question: ClientQuestion) => {
    // An admin's client directory can be broader than their grants. Check the
    // effective session before showing names and again before using a choice.
    const check = async (ids: string[]) => {
      const session = await api.session();
      if (session.viewingAs || session.user.id !== userId || ids.some(id => !session.clientIds.includes(id))) {
        throw new Error('Your access changed. Reload and choose a client again.');
      }
    };
    await check([question.current.id, ...question.alternatives.map(c => c.id)]);
    if (!active.current || resolve.current) return null;
    const chosen = await new Promise<string | null>(done => {
      const finish = (id: string | null) => {
        resolve.current = null;
        setPending(null);
        done(id);
      };
      resolve.current = finish;
      setPending({ ...question, finish });
    });
    if (chosen) await check([chosen]);
    return active.current ? chosen : null;
  }, [userId]);

  return { confirm, dialog: pending && !disabled && <ClientConfirmation {...pending} /> };
}

function ClientConfirmation({ current, alternatives, command, finish }: Pending) {
  const [choice, setChoice] = useState(alternatives.length === 1 ? alternatives[0].id : '');
  const cancel = () => finish(null);
  const verb = command ? 'Continue' : 'Send';
  return <Modal open onClose={cancel} title="Which client should I use?"
    description={<span className="break-words">You have <strong>{current.name} (#{current.ordinal})</strong> selected.{' '}
      {alternatives.length === 1
        ? <>{verb} for <strong>{alternatives[0].name} (#{alternatives[0].ordinal})</strong> instead?</>
        : 'Choose a different client or keep the current selection.'}</span>}
    footer={<>
      <Button onClick={cancel}>Cancel</Button>
      <Button onClick={() => finish(current.id)}>Keep current</Button>
      <Button variant="primary" disabled={!choice} onClick={() => finish(choice)}>Switch client</Button>
    </>}>
    {alternatives.length > 1 && <Select aria-label="Switch to client" value={choice} onChange={e => setChoice(e.target.value)}>
      <option value="">Choose a client</option>
      {alternatives.map(c => <option key={c.id} value={c.id}>#{c.ordinal} · {c.name}</option>)}
    </Select>}
    <p className="mt-1 text-[13px] text-muted">Both choices {command ? 'open the requested view' : 'send your message'}. Cancel keeps your draft.</p>
  </Modal>;
}
