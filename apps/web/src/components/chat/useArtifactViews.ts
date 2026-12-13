import { useCallback, useRef, useState } from 'react';
import type { ArtifactView } from '@koup-agents/contracts';
import { ApiRequestError, errorMessage, request } from '@/lib/api';
import { useToast } from '../ui';

type Snapshot = {views:ArtifactView[]; readOnly?:boolean; previewId?:string};
type Change = {messageId:string} | {artifactId:string; pinned:boolean};

export function useArtifactViews(chat: string | undefined, link: string | null, onDenied: (error: unknown) => void) {
  const [views, setViews] = useState<ArtifactView[]>([]);
  const [previewId, setPreviewId] = useState<string>();
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checkingTabs,setCheckingTabs] = useState(false);
  const generation = useRef(0);
  const toast = useToast();

  const invalidate = useCallback(() => {
    ++generation.current;
    setViews([]);
    setCheckingTabs(false);
    setPreviewId(undefined);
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
      setViews(result.views);
      setCheckingTabs(false);
      setPreviewId(result.previewId);
      setReady(!result.readOnly);
      return result;
    } catch (error) {
      if (error instanceof ApiRequestError && [403,404].includes(error.status)) {
        invalidate();
        if (!change) { onDenied(error); return; }
        void sync();
      } else if (version === generation.current) {
        // A replacement must never display an old snapshot after a failed check.
        invalidate();
      }
      toast('danger',errorMessage(error));
    } finally {
      if (change) setSaving(false);
    }
  },[chat,link,onDenied,toast,invalidate]);
  const recheckTabs = () => {
    setCheckingTabs(true);
    void sync();
  };
  return { views, ready, saving, sync, invalidate, checkingTabs, recheckTabs, preview:previewId === link ? link : null };
}
