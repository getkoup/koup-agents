import { useCallback, useRef, useState } from 'react';
import type { ArtifactView } from '@koup-agents/contracts';
import { ApiRequestError, errorMessage, request } from '@/lib/api';
import { useToast } from '../ui';

type Change = {messageId:string} | {artifactId:string; pinned:boolean};

export function useArtifactViews(chat: string | undefined, link: string | null, onDenied: (error: unknown) => void) {
  const [views, setViews] = useState<ArtifactView[]>([]);
  const [previewId, setPreviewId] = useState<string>();
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const generation = useRef(0);
  const toast = useToast();

  const sync = useCallback(async (change?: Change) => {
    if (!chat) return;
    const version = ++generation.current;
    if (change) setSaving(true);
    try {
      const method = !change ? 'GET' : 'pinned' in change ? 'PATCH' : 'POST';
      const result = await request<{views:ArtifactView[]; readOnly?:boolean; previewId?:string}>(
        method,`/conversations/${chat}/artifacts`,{body:change,query:!change && link?.length === 36 ? {messageId:link} : undefined});
      if (version === generation.current) {
        setViews(result.views);
        setPreviewId(result.previewId);
        setReady(!result.readOnly);
      }
      return result.views;
    } catch (error) {
      if (error instanceof ApiRequestError && [403,404].includes(error.status)) {
        setPreviewId(undefined);
        if (!change) { setViews([]); onDenied(error); return; }
      }
      toast('danger',errorMessage(error));
    } finally {
      if (change) setSaving(false);
    }
  },[chat,link,onDenied,toast]);
  return { views, ready, saving, sync, preview:previewId === link ? link : null };
}
