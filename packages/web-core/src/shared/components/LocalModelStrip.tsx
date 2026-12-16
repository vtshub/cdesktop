import { useEffect, useState } from 'react';
import { Tooltip } from '@vibe/ui/components/Tooltip';

// The local model switcher (D:\_PROJECTS\local-ai\model-router.py) on 127.0.0.1:8080:
// /v1/monitor = model state, speed, GPU, RAM; /v1/mode = the Loop checkbox, kept on the switcher until changed.
const ROUTER = 'http://127.0.0.1:8080';

type Monitor = {
  state: 'unloaded' | 'loading' | 'idle' | 'generating' | 'queued' | 'error';
  detail?: { name?: string; secs?: number };
  backend?: string | null;
  rates?: { answer_tok_s?: number | null } | null;
  last_timings?: { predicted_per_second?: number } | null;
  gpu?: {
    util_pct?: number;
    used_mib?: number;
    total_mib?: number;
    temp_c?: number;
    power_w?: number;
  } | null;
  ram?: { used_gib?: number; total_gib?: number };
};

const NAMES: Record<string, string> = {
  flash: 'Flash-Next',
  qwen4: 'Qwen4 (Basalt)',
  'qwen4-strata': 'Qwen4 (Strata)',
  'qwen4-loop': 'Qwen4 Loop (Strata)',
};

const DOT: Record<string, string> = {
  unloaded: 'bg-low/50',
  loading: 'bg-[#5aa9ff] animate-pulse',
  idle: 'bg-low',
  generating: 'bg-[#3ecf8e] animate-pulse',
  queued: 'bg-[#e8b04a]',
  error: 'bg-error',
};

export function isLocalRouterProvider(baseUrl?: string | null) {
  return (
    !!baseUrl && /^https?:\/\/(127\.0\.0\.1|localhost):8080\/?$/.test(baseUrl)
  );
}

export function LocalModelStrip({ modelId }: { modelId?: string | null }) {
  const [m, setM] = useState<Monitor | null>(null);
  const [loop, setLoop] = useState<boolean | null>(null);
  const [loopFor, setLoopFor] = useState<string[]>([]);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const r = await fetch(`${ROUTER}/v1/monitor`, { cache: 'no-store' });
        if (alive) setM(await r.json());
      } catch {
        if (alive) setM({ state: 'error' });
      }
    };
    tick();
    const id = setInterval(tick, 2000);
    fetch(`${ROUTER}/v1/mode`)
      .then((r) => r.json())
      .then((d) => {
        if (!alive) return;
        setLoop(!!d.loop);
        setLoopFor(d.loop_for ?? []);
      })
      .catch(() => {});
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  const loopApplies =
    !!modelId && loopFor.some((k) => modelId.toLowerCase().startsWith(k));

  const toggleLoop = async (on: boolean) => {
    setLoop(on);
    try {
      const r = await fetch(`${ROUTER}/v1/mode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ loop: on }),
      });
      setLoop(!!(await r.json()).loop);
    } catch {
      setLoop(!on);
    }
  };

  const state = m?.state ?? 'error';
  const name = m?.backend ? (NAMES[m.backend] ?? m.backend) : '';
  const speed =
    state === 'generating' && m?.rates?.answer_tok_s
      ? m.rates.answer_tok_s
      : m?.last_timings?.predicted_per_second;
  const g = m?.gpu ?? {};
  const gb = (mib?: number) => (mib ?? 0) / 1024;

  // Short line for the footer; the full picture is in the hover text and the Monitor panel.
  const label =
    state === 'loading'
      ? `loading ${m?.detail?.secs ?? 0} s`
      : state === 'unloaded'
        ? 'unloaded'
        : state === 'error'
          ? 'offline'
          : speed
            ? `${Math.round(speed)} tok/s`
            : 'idle';
  const machine =
    g.util_pct != null
      ? `GPU ${Math.round(g.util_pct)}% · ${Math.round(gb(g.used_mib))}/${Math.round(gb(g.total_mib))} GB`
      : '';
  const full = [
    name && `Loaded: ${name}`,
    state === 'loading' &&
      `Loading ${NAMES[m?.detail?.name ?? ''] ?? ''}`,
    g.util_pct != null &&
      `GPU ${Math.round(g.util_pct)}% · VRAM ${gb(g.used_mib).toFixed(1)}/${Math.round(gb(g.total_mib))} GB · ${Math.round(g.temp_c ?? 0)}° · ${Math.round(g.power_w ?? 0)} W`,
    m?.ram && `RAM ${m.ram.used_gib}/${Math.round(m.ram.total_gib ?? 0)} GB`,
    'Click to open the monitor in a new tab',
  ]
    .filter(Boolean)
    .join('\n');

  return (
    <div className="flex min-w-0 items-center gap-base overflow-hidden text-xs text-low whitespace-nowrap">
      <Tooltip
        content={
          loopApplies
            ? 'Loop T2: the model runs its middle layers twice. Solves more hard tasks, ~1.8x slower. Switching restarts the model (~35 s). Stays on until you turn it off.'
            : 'Loop is available for Qwen4 only'
        }
        side="top"
      >
        <label
          className={`flex shrink-0 items-center gap-half select-none ${loopApplies ? 'cursor-pointer text-normal' : 'opacity-40 cursor-not-allowed'}`}
        >
          <input
            type="checkbox"
            className="accent-[#3ecf8e]"
            checked={!!loop && loopApplies}
            disabled={!loopApplies || loop === null}
            onChange={(e) => toggleLoop(e.target.checked)}
          />
          Loop
        </label>
      </Tooltip>
      <button
        type="button"
        title={full}
        className="flex min-w-0 items-center gap-half overflow-hidden rounded-sm px-half hover:bg-panel"
        onClick={() => window.open(`${ROUTER}/monitor`, '_blank')}
      >
        <span
          className={`inline-block size-[7px] shrink-0 rounded-full ${DOT[state] ?? DOT.error}`}
        />
        <span className="shrink-0">{label}</span>
        {machine && <span className="truncate opacity-80">· {machine}</span>}
      </button>
    </div>
  );
}
