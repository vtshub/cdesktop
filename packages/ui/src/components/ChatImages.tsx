import { createContext, useContext, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, Trash2 } from 'lucide-react';
import { cn } from '../lib/cn';

/** Pictures the user can delete from a chat (their own attachments and the agent's pictures). */
export type ChatImageActions = {
  /** True when this picture was deleted from the chat. */
  isHidden: (path: string) => boolean;
  /** Deletes the picture from the chat and from what the model sees. */
  remove: (path: string) => Promise<void>;
};

export const ChatImagesContext = createContext<ChatImageActions | null>(null);

export function useChatImages() {
  return useContext(ChatImagesContext);
}

function norm(p: string) {
  let s = p
    .trim()
    .replace(/^<+|>+$/g, '')
    .trim()
    .replace(/\\/g, '/')
    .toLowerCase();
  if (s.startsWith('./')) s = s.slice(2);
  return s;
}

/** The same picture: equal paths, or one is the other with leading folders (relative vs absolute). */
export function samePicture(a: string, b: string) {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  return x === y || x.endsWith('/' + y) || y.endsWith('/' + x);
}

/**
 * The trash button on a picture: shows on hover, the first click asks "Delete?", the second deletes.
 * `size="md"` for full pictures, `"sm"` for the 40 px attachment chips.
 */
export function RemoveImageButton({
  onRemove,
  size = 'md',
  className,
}: {
  onRemove: () => Promise<void>;
  size?: 'sm' | 'md';
  className?: string;
}) {
  const { t } = useTranslation('common');
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!armed || busy) return;
    const id = window.setTimeout(() => setArmed(false), 4000);
    return () => window.clearTimeout(id);
  }, [armed, busy]);

  const icon = size === 'sm' ? 'w-2.5 h-2.5' : 'w-3.5 h-3.5';
  return (
    <button
      type="button"
      aria-label={t('chat.deleteImage', 'Delete picture')}
      title={
        armed
          ? t(
              'chat.deleteImageConfirm',
              'Click again: the picture leaves this chat and what the model sees'
            )
          : t('chat.deleteImage', 'Delete picture')
      }
      className={cn(
        'absolute z-10 flex items-center justify-center rounded-full transition-opacity',
        size === 'sm'
          ? 'top-1 right-1 h-4 min-w-4'
          : 'top-1.5 right-1.5 h-6 min-w-6',
        armed || busy
          ? 'opacity-100 bg-error text-[#fff] px-1.5 shadow'
          : 'opacity-0 group-hover:opacity-100 bg-foreground/70 hover:bg-error hover:text-[#fff] text-background',
        className
      )}
      onClick={async (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (busy) return;
        if (!armed) {
          setArmed(true);
          return;
        }
        setBusy(true);
        try {
          await onRemove();
        } catch (err) {
          window.alert(
            `${t('chat.deleteImageFailed', 'Could not delete the picture')}: ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        } finally {
          setBusy(false);
          setArmed(false);
        }
      }}
    >
      {busy ? (
        <Loader2 className={cn(icon, 'animate-spin')} />
      ) : armed ? (
        <span
          className={
            size === 'sm' ? 'text-[9px] font-medium' : 'text-xs font-medium'
          }
        >
          {t('chat.deleteImageAsk', 'Delete?')}
        </span>
      ) : (
        <Trash2 className={icon} />
      )}
    </button>
  );
}
