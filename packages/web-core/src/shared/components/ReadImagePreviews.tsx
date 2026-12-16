import { useEffect, useState } from 'react';
import { makeLocalApiRequest } from '@/shared/lib/localApiTransport';

// Pictures the agent opened with Read, shown under the tool line the way the Claude app shows them.
const IMAGE_RE = /\.(png|jpe?g|webp|gif|bmp)$/i;

export function imagePaths(paths: (string | undefined | null)[]): string[] {
  return paths.filter((p): p is string => !!p && IMAGE_RE.test(p.trim()));
}

function Thumb({ workspaceId, path }: { workspaceId: string; path: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let url: string | null = null;
    let alive = true;
    makeLocalApiRequest(
      `/api/workspaces/${workspaceId}/integration/files/image?path=${encodeURIComponent(path)}`
    )
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        url = URL.createObjectURL(await r.blob());
        if (alive) setSrc(url);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [workspaceId, path]);

  const name = path.split(/[\\/]/).pop();
  if (failed) return null;
  return (
    <button
      type="button"
      title={`${path}\nClick to open full size`}
      className="block shrink-0 overflow-hidden rounded-sm border border-border bg-secondary hover:border-low"
      onClick={() => src && window.open(src, '_blank')}
    >
      {src ? (
        <img src={src} alt={name} className="block max-h-[180px] max-w-[320px] object-contain" />
      ) : (
        <div className="h-[60px] w-[90px] animate-pulse" />
      )}
    </button>
  );
}

export function ReadImagePreviews({
  workspaceId,
  paths,
}: {
  workspaceId?: string | null;
  paths: string[];
}) {
  if (!workspaceId || paths.length === 0) return null;
  return (
    <div className="ml-6 mt-half mb-base flex flex-wrap gap-half">
      {paths.map((p) => (
        <Thumb key={p} workspaceId={workspaceId} path={p} />
      ))}
    </div>
  );
}
