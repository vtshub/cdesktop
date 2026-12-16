import { useEffect, useState, type ReactNode } from 'react';
import { ChatDotsIcon } from '@phosphor-icons/react';
import { cn } from '../lib/cn';

export interface ChatThinkingMessageRenderProps {
  content: string;
  workspaceId?: string;
  className?: string;
}

interface ChatThinkingMessageProps {
  content: string;
  className?: string;
  workspaceId?: string;
  renderMarkdown: (props: ChatThinkingMessageRenderProps) => ReactNode;
  onIconClick?: () => void;
}

// How reasoning is shown in every chat, switched by clicking the dots icon of any reasoning block:
// 'short' = two faded lines, 'line' = one line with the word count, 'full' = all of it.
// A click on the text itself opens or closes just that block.
type ThinkingMode = 'short' | 'line' | 'full';
const MODES: ThinkingMode[] = ['short', 'line', 'full'];
const KEY = 'cdt.thinkingMode';
const EVENT = 'cdt-thinking-mode';
const LABEL: Record<ThinkingMode, string> = {
  short: 'Reasoning: two lines',
  line: 'Reasoning: one line',
  full: 'Reasoning: full',
};

function readMode(): ThinkingMode {
  const v = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
  return (MODES as string[]).includes(v ?? '') ? (v as ThinkingMode) : 'short';
}

function useThinkingMode(): [ThinkingMode, () => void] {
  const [mode, setMode] = useState<ThinkingMode>(readMode);
  useEffect(() => {
    const sync = () => setMode(readMode());
    window.addEventListener(EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  const cycle = () => {
    const next = MODES[(MODES.indexOf(readMode()) + 1) % MODES.length];
    localStorage.setItem(KEY, next);
    window.dispatchEvent(new Event(EVENT));
  };
  return [mode, cycle];
}

export function ChatThinkingMessage({
  content,
  className,
  workspaceId,
  renderMarkdown,
}: ChatThinkingMessageProps) {
  const [mode, cycle] = useThinkingMode();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [mode]);
  const full = mode === 'full' || open;
  const words = content.trim() ? content.trim().split(/\s+/).length : 0;

  return (
    <div className={cn('flex items-start gap-base text-sm text-low', className)}>
      <button
        type="button"
        onClick={cycle}
        className="shrink-0 pt-0.5 cursor-pointer hover:text-normal"
        aria-label="Inspect thinking entry"
        title={`${LABEL[mode]}. Click to switch for all chats: two lines → one line → full`}
      >
        <ChatDotsIcon className="size-icon-base" />
      </button>
      <div
        className={cn('min-w-0 flex-1', !full && 'cursor-pointer opacity-70 hover:opacity-100')}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('a,button')) return;
          if (window.getSelection()?.toString()) return;
          setOpen((o) => !o);
        }}
        title={full ? undefined : 'Click to show all of this reasoning'}
      >
        {!full && mode === 'line' ? (
          <div className="truncate text-xs italic">
            Reasoning · {words} words — {content.replace(/\s+/g, ' ').slice(0, 140)}
          </div>
        ) : (
          <div
            className={cn(!full && 'max-h-[2.9em] overflow-hidden')}
            style={full ? undefined : { maskImage: 'linear-gradient(to bottom, black 55%, transparent)' }}
          >
            {renderMarkdown({ content, workspaceId, className: 'text-sm' })}
          </div>
        )}
      </div>
    </div>
  );
}
