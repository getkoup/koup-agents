import { useCallback, useRef, useState } from 'react';
import type { ArtifactView } from '@koup-agents/contracts';
import { ApiRequestError, errorMessage, request } from '@/lib/api';
import { useToast } from '../ui';
import { accessLost, afterArtifactFailure, type ArtifactSnapshot, type pinChange } from './artifactLibrary';

type Snapshot = {views:ArtifactView[]; readOnly?:boolean; previewId?:string};
type Change = {messageId:string; pin?:true} | ReturnType<typeof pinChange>;

export function useArtifactViews(chat: string | undefined, link: string | null, onDenied: (error: unknown) => void) {
  const [{views,previewId,checkingTabs}, setSnapshot] = useState<ArtifactSnapshot>({views:[],checkingTabs:false});
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const generation = useRef(0);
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
      const result = await request<Snapshot>(
        method,`/conversations/${chat}/artifacts`,{body:change,query:link?.length === 36 ? {messageId:link} : undefined});
      if (version !== generation.current) return;
      setSnapshot({views:result.views,previewId:result.previewId,checkingTabs:false});
      setReady(!result.readOnly);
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
  },[chat,link,onDenied,toast,invalidate]);
  const recheckTabs = () => {
    setSnapshot(previous => ({...previous,checkingTabs:true}));
    void sync();
  };
  return { views, ready, saving, sync, invalidate, checkingTabs, recheckTabs, preview:previewId === link ? link : null };
}
