import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { ArtifactView } from '@koup-agents/contracts';
import { ApiRequestError, errorMessage, request } from '@/lib/api';
import { useToast } from '../ui';
import { accessLost, afterArtifactFailure, type ArtifactSnapshot, type pinChange } from './artifactLibrary';

type Snapshot = {views:ArtifactView[]; readOnly?:boolean; previewId?:string};
type Change = {messageId:string; pin?:true} | ReturnType<typeof pinChange>;

export function useArtifactViews(chat: string | undefined, link: string | null, onDenied: (error: unknown) => void) {
  const [{views,previewId,checkingTabs}, setSnapshot] = useState<ArtifactSnapshot>({views:[],checkingTabs:false});
  const [checkedLink, setCheckedLink] = useState<string | null>();
  const ready = checkedLink !== undefined && (!link || checkedLink === link);
  const [saving, setSaving] = useState(false);
  const generation = useRef(0);
  const requestedLink = useRef(link);
  const toast = useToast();

  const invalidate = useCallback(() => {
    ++generation.current;
    setSnapshot(previous => afterArtifactFailure(previous,true));
  },[]);

  const sync = useCallback(async function sync(change?: Change): Promise<Snapshot | undefined> {
    if (!chat) return;
    const version = ++generation.current;
    if (change) setSaving(true);
    try {
      const method = !change ? 'GET' : 'pinned' in change ? 'PATCH' : 'POST';
      const target = requestedLink.current;
      const result = await request<Snapshot>(
        method,`/conversations/${chat}/artifacts`,{body:change,query:target?.length === 36 ? {messageId:target} : undefined});
      if (version !== generation.current) return;
      setSnapshot({views:result.views,previewId:result.previewId,checkingTabs:false});
      setCheckedLink(result.readOnly ? undefined : requestedLink.current);
      return result;
    } catch (error) {
      if (error instanceof ApiRequestError && accessLost(error.status)) {
        invalidate();
        if (!change || error.status===401) { onDenied(error); return; }
        void sync();
      } else if (change && error instanceof ApiRequestError && error.status === 409) {
        void sync();
      } else if (version === generation.current) {
        setSnapshot(previous => afterArtifactFailure(previous));
      }
      toast('danger',errorMessage(error));
    } finally {
      if (change) setSaving(false);
    }
  },[chat,onDenied,toast,invalidate]);
  const recheckTabs = useCallback(() => {
    setSnapshot(previous => ({...previous,checkingTabs:true}));
    void sync();
  },[sync]);
  // Keep sync stable for the conversation stream. A new deep link needs a
  // fresh check. Clearing the URL must not supersede an in-flight tab check.
  useLayoutEffect(() => {
    if (link === requestedLink.current) return;
    requestedLink.current = link;
    if (link) recheckTabs();
    else setCheckedLink(previous => previous === undefined ? undefined : null);
  },[link,recheckTabs]);
  return { views, ready, saving, sync, invalidate, checkingTabs, recheckTabs, preview:previewId === link ? link : null };
}
