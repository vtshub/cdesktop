import { useCallback, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  samePicture,
  type ChatImageActions,
} from '@vibe/ui/components/ChatImages';
import { sessionsApi } from '@/shared/lib/api';

const hiddenImagesKey = (sessionId?: string) => [
  'chat-hidden-images',
  sessionId,
];

/** The chat's deleted pictures and the delete action, shared by every message of the chat. */
export function useChatImageActions(
  sessionId?: string | null
): ChatImageActions | null {
  const queryClient = useQueryClient();
  const id = sessionId ?? undefined;
  const { data, isError } = useQuery({
    queryKey: hiddenImagesKey(id),
    queryFn: () => sessionsApi.getHiddenImages(id as string),
    enabled: !!id,
    staleTime: 60_000,
  });

  const remove = useCallback(
    async (path: string) => {
      if (!id) return;
      const list = await sessionsApi.removeImage(id, path);
      queryClient.setQueryData(hiddenImagesKey(id), list);
    },
    [id, queryClient]
  );

  return useMemo(() => {
    if (!id) return null;
    const hidden = data ?? [];
    // Until the list arrives every picture counts as deleted, so a deleted one never flashes up or loads;
    // if the list cannot be read, all are shown.
    const waiting = data === undefined && !isError;
    return {
      isHidden: (path: string) =>
        waiting || hidden.some((h) => samePicture(h, path)),
      remove,
    };
  }, [id, data, isError, remove]);
}
