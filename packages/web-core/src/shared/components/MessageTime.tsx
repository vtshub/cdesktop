// Small date-and-time caption under a chat message. Today shows only the time; other days add the date.
export function MessageTime({ ts, align = 'left' }: { ts?: string | null; align?: 'left' | 'right' }) {
  if (!ts) return null;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const date = d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
  return (
    <div
      className={`select-none text-[10px] leading-none text-low opacity-70 mt-half mb-half ${align === 'right' ? 'text-right' : ''}`}
      title={d.toLocaleString()}
    >
      {sameDay ? time : `${date}, ${time}`}
    </div>
  );
}
