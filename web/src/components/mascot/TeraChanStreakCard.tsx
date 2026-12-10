import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StatsUserRow } from '../../lib/api';
import { SectionCard, StatusPill } from '../ui/Primitives';

type MascotSpriteKey =
  | 'idle_neutral'
  | 'lit_happy'
  | 'lit_smug'
  | 'pending_work'
  | 'broken_pout'
  | 'poke_react'
  | 'talk_happy'
  | 'talk_nag';

type CompanionMode = 'lit_low' | 'lit_high' | 'pending' | 'broken' | 'weekend';

type ChoreoStep =
  | { kind: 'sprite'; sprite: MascotSpriteKey; durationMs: number }
  | { kind: 'talk'; sprite: MascotSpriteKey };

const SPRITE_URLS: Record<MascotSpriteKey, string> = {
  idle_neutral: '/mascot/idle_neutral.webp',
  lit_happy: '/mascot/lit_happy.webp',
  lit_smug: '/mascot/lit_smug.webp',
  pending_work: '/mascot/pending_work.webp',
  broken_pout: '/mascot/broken_pout.webp',
  poke_react: '/mascot/poke_react.webp',
  talk_happy: '/mascot/talk_happy.webp',
  talk_nag: '/mascot/talk_nag.webp',
};

const CHOREOGRAPHY: Record<CompanionMode, ChoreoStep[]> = {
  lit_low: [
    { kind: 'sprite', sprite: 'idle_neutral', durationMs: 6000 },
    { kind: 'sprite', sprite: 'lit_happy', durationMs: 6000 },
    { kind: 'sprite', sprite: 'idle_neutral', durationMs: 6000 },
    { kind: 'talk', sprite: 'talk_happy' },
    { kind: 'sprite', sprite: 'idle_neutral', durationMs: 6000 },
    { kind: 'sprite', sprite: 'lit_smug', durationMs: 6000 },
  ],
  lit_high: [
    { kind: 'sprite', sprite: 'idle_neutral', durationMs: 6000 },
    { kind: 'sprite', sprite: 'lit_smug', durationMs: 6000 },
    { kind: 'sprite', sprite: 'idle_neutral', durationMs: 6000 },
    { kind: 'talk', sprite: 'talk_happy' },
    { kind: 'sprite', sprite: 'idle_neutral', durationMs: 6000 },
    { kind: 'sprite', sprite: 'lit_happy', durationMs: 6000 },
  ],
  pending: [
    { kind: 'sprite', sprite: 'idle_neutral', durationMs: 6000 },
    { kind: 'sprite', sprite: 'pending_work', durationMs: 6000 },
    { kind: 'sprite', sprite: 'idle_neutral', durationMs: 6000 },
    { kind: 'talk', sprite: 'talk_nag' },
  ],
  broken: [
    { kind: 'sprite', sprite: 'broken_pout', durationMs: 6000 },
    { kind: 'sprite', sprite: 'idle_neutral', durationMs: 6000 },
    { kind: 'talk', sprite: 'talk_nag' },
  ],
  weekend: [
    { kind: 'sprite', sprite: 'idle_neutral', durationMs: 6000 },
    { kind: 'sprite', sprite: 'lit_smug', durationMs: 6000 },
    { kind: 'sprite', sprite: 'idle_neutral', durationMs: 6000 },
    { kind: 'talk', sprite: 'talk_happy' },
  ],
};

function MiniDayShield({ lit }: { lit: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 shrink-0" aria-hidden="true">
      <path
        d="M12 2L20 5.5V12C20 17 16.5 20.8 12 22C7.5 20.8 4 17 4 12V5.5L12 2Z"
        fill={lit ? '#ea580c' : 'var(--muted)'}
      />
      <path
        d="M12 7C13.8 9.2 15.2 11 15 14C15 16.2 13.7 17.5 12 17.5C10.3 17.5 9 16.2 9 14C9 12.2 10.2 10.5 11.2 9.5C11.2 10.8 11.8 11.5 12.3 11.5C11.8 10 11.8 8.3 12 7Z"
        fill={lit ? '#fef08a' : '#e2e8f0'}
      />
    </svg>
  );
}

function deriveMode(streak: StatsUserRow['streak']): CompanionMode {
  const isWeekendToday = streak.weekStrip?.some((d) => d.isToday && d.isWeekend) ?? false;
  if (isWeekendToday && streak.streakStatus !== 'lit') {
    return 'weekend';
  }
  if (streak.streakStatus === 'lit') {
    const isHigh = streak.currentStreak >= 5 || (streak.currentStreak >= streak.bestStreak && streak.currentStreak >= 3);
    return isHigh ? 'lit_high' : 'lit_low';
  }
  if (streak.streakStatus === 'pending_today') {
    return 'pending';
  }
  return 'broken';
}

function buildDialogLines(
  mode: CompanionMode,
  firstName: string,
  curDays: number,
  bestDays: number,
): string[] {
  const name = firstName || 'Analis';
  switch (mode) {
    case 'lit_high':
      return [
        `Hehe, ${curDays} hari tanpa putus, ${name}! Rekor terbaik ${bestDays} hari makin kokoh.`,
        `Telemetry bersih dan streak ${curDays} hari menyala terang. SOC aman di tangan kamu!`,
        `Konsistensi kelas A+, ${name}. Pertahankan ritme bagusnya sampai akhir shift ya.`,
      ];
    case 'lit_low':
      return [
        `Mantap ${name}! Streak ${curDays} hari berturut-turut menyala. Lanjut jaga ritme hari ini ya!`,
        `Report hari ini sudah aman masuk antrean. Tera-Chan bangga sama konsistensi kamu!`,
        `Hari ke-${curDays} aman! Sedikit lagi bisa pecahin rekor ${bestDays} hari nih.`,
      ];
    case 'pending':
      return [
        `Eh ${name}, hari ini belum ada submit case lho! Yuk kirim minimal 1 alert sebelum ganti hari WIB.`,
        `Sayang banget kalau streak ${curDays} hari putus malam ini... ayo gas 1 case dulu!`,
        `Sensor Wazuh terus jalan nih, tinggal submit 1 report biar streak hari ini langsung menyala.`,
      ];
    case 'weekend':
      return [
        `Akhir pekan WIB, ${name}! Streak ${curDays} hari tetap aman tanpa submit. Istirahat dulu ya!`,
        `Weekend mode aktif! Tidak perlu kejar streak sampai Senin nanti.`,
      ];
    case 'broken':
    default:
      return [
        `Hmph... streak-nya lagi padam nih, ${name}. Ayo mulai nyalakan lagi dari hari ke-1 sekarang!`,
        `Jangan lama-lama kosong ya, Tera-Chan nungguin case pertama kamu hari ini.`,
        `Pernah tembus ${bestDays} hari lho! Pasti bisa balikin lagi ritmenya hari ini.`,
      ];
  }
}

const POKE_LINES = [
  'Eh?! Jangan dicolek terus dong, nanti fokus monitor Wazuh-nya buyar nih!',
  'Hehe, hadir! Semua sensor SOC aman, kamu juga semangat terus ya!',
  'Siap komandan! Klik aja kapan pun butuh semangat shift.',
];

interface TeraChanStreakCardProps {
  streak?: StatsUserRow['streak'];
  displayName?: string;
}

export function TeraChanStreakCard({ streak, displayName }: TeraChanStreakCardProps) {
  const firstName = useMemo(() => (displayName || '').trim().split(/\s+/)[0] || 'Analis', [displayName]);
  const mode: CompanionMode = useMemo(() => (streak ? deriveMode(streak) : 'broken'), [streak]);

  const talkSprite: MascotSpriteKey =
    mode === 'pending' || mode === 'broken' ? 'talk_nag' : 'talk_happy';

  const restSprite: MascotSpriteKey = mode === 'broken' ? 'broken_pout' : 'idle_neutral';

  const [activeSprite, setActiveSprite] = useState<MascotSpriteKey>(restSprite);
  const [displayedText, setDisplayedText] = useState('');
  const [isTyping, setIsTyping] = useState(false);

  const stepIdxRef = useRef(0);
  const lineIdxRef = useRef(0);
  const stepTimerRef = useRef<number | null>(null);
  const typeTimerRef = useRef<number | null>(null);
  const settleTimerRef = useRef<number | null>(null);

  const lines = useMemo(
    () => buildDialogLines(mode, firstName, streak?.currentStreak ?? 0, streak?.bestStreak ?? 0),
    [mode, firstName, streak?.currentStreak, streak?.bestStreak],
  );

  // Preload all 8 WebP sprites so choreography transitions are seamless
  useEffect(() => {
    Object.values(SPRITE_URLS).forEach((src) => {
      const img = new Image();
      img.src = src;
    });
  }, []);

  const clearAllTimers = useCallback(() => {
    if (stepTimerRef.current !== null) {
      window.clearTimeout(stepTimerRef.current);
      stepTimerRef.current = null;
    }
    if (typeTimerRef.current !== null) {
      window.clearInterval(typeTimerRef.current);
      typeTimerRef.current = null;
    }
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearAllTimers, [clearAllTimers]);

  const runTalkStep = useCallback(
    (text: string, sprite: MascotSpriteKey, onDone: () => void) => {
      clearAllTimers();
      setDisplayedText('');
      setIsTyping(true);
      setActiveSprite(sprite);

      let pos = 0;
      typeTimerRef.current = window.setInterval(() => {
        pos += 1;
        setDisplayedText(text.slice(0, pos));
        if (pos >= text.length) {
          if (typeTimerRef.current !== null) {
            window.clearInterval(typeTimerRef.current);
            typeTimerRef.current = null;
          }
          setIsTyping(false);
          settleTimerRef.current = window.setTimeout(onDone, 220);
        }
      }, 24);
    },
    [clearAllTimers],
  );

  const scheduleNextChoreo = useCallback(
    (nextMode: CompanionMode, modeLines: string[], stepIndex: number) => {
      const seq = CHOREOGRAPHY[nextMode];
      const idx = stepIndex % seq.length;
      stepIdxRef.current = idx;
      const step = seq[idx];

      if (step.kind === 'talk') {
        lineIdxRef.current = (lineIdxRef.current + 1) % modeLines.length;
        runTalkStep(modeLines[lineIdxRef.current], step.sprite, () => {
          scheduleNextChoreo(nextMode, modeLines, idx + 1);
        });
        return;
      }

      setActiveSprite(step.sprite);
      stepTimerRef.current = window.setTimeout(() => {
        scheduleNextChoreo(nextMode, modeLines, idx + 1);
      }, step.durationMs);
    },
    [runTalkStep],
  );

  // Start with greeting talk step on mount/streak state change, then enter choreography loop
  useEffect(() => {
    if (!streak) return;
    lineIdxRef.current = 0;
    stepIdxRef.current = 0;
    runTalkStep(lines[0], talkSprite, () => {
      scheduleNextChoreo(mode, lines, 0);
    });
    return clearAllTimers;
  }, [streak?.streakStatus, streak?.currentStreak, mode, lines, talkSprite, runTalkStep, scheduleNextChoreo, clearAllTimers]);

  const handlePoke = () => {
    clearAllTimers();
    setIsTyping(false);
    setActiveSprite('poke_react');
    const line = POKE_LINES[Math.floor(Math.random() * POKE_LINES.length)];
    setDisplayedText(line);
    stepTimerRef.current = window.setTimeout(() => {
      scheduleNextChoreo(mode, lines, 0);
    }, 3000);
  };

  const dotCls =
    mode === 'pending'
      ? 'bg-amber-400'
      : mode === 'broken'
        ? 'bg-rose-500'
        : mode === 'lit_high' || mode === 'weekend'
          ? 'bg-sky-400'
          : 'bg-emerald-500';

  const glowCls =
    mode === 'pending'
      ? 'bg-amber-400'
      : mode === 'broken'
        ? 'bg-rose-500'
        : 'bg-sky-400';

  const pillStatus =
    streak?.streakStatus === 'lit' || mode === 'weekend'
      ? 'completed'
      : streak?.streakStatus === 'pending_today'
        ? 'pending'
        : 'failed';

  const pillLabel =
    mode === 'weekend'
      ? 'Weekend Aman'
      : streak?.streakStatus === 'lit'
        ? mode === 'lit_high'
          ? 'Menyala Terus'
          : 'Menyala'
        : streak?.streakStatus === 'pending_today'
          ? 'Belum Submit'
          : 'Terputus';

  return (
    <SectionCard className="lg:col-span-6 h-full" title="Weekday Streak (WIB)">
      {streak ? (
        <div className="space-y-3.5">
          <div className="flex flex-col sm:flex-row items-stretch gap-3.5">
            {/* Tera-Chan SOC Comms Monitor Frame */}
            <button
              type="button"
              onClick={handlePoke}
              title="Klik Tera-Chan untuk menyapa"
              aria-label="Maskot Tera-Chan — klik untuk interaksi"
              className="group relative shrink-0 mx-auto sm:mx-0 w-[164px] h-[252px] rounded-xl border border-[var(--line-strong)] bg-[var(--mascot-bezel)] overflow-hidden flex flex-col shadow-xs hover:border-[var(--ws-accent)] transition-colors focus:outline-none focus:ring-2 focus:ring-[var(--ws-accent)]"
            >
              <div className="relative z-10 px-2.5 py-1.5 bg-[var(--mascot-bezel-bar)] backdrop-blur-xs border-b border-[var(--line)] flex items-center justify-between text-xs font-mono-tabular">
                <span className="inline-flex items-center gap-1.5 font-bold tracking-wide text-[var(--text)]">
                  <span className={`w-2 h-2 rounded-full ${dotCls}`} />
                  TERA-CHAN
                </span>
                <span className="text-[var(--muted)]">LIVE</span>
              </div>

              <div className="relative flex-1 soc-screen-bg flex items-end justify-center overflow-hidden">
                <div
                  className={`absolute inset-x-3 bottom-4 h-36 rounded-full blur-2xl opacity-35 pointer-events-none transition-colors ${glowCls}`}
                />
                <img
                  src={SPRITE_URLS[activeSprite]}
                  alt="Tera-Chan SOC Companion"
                  draggable={false}
                  className="relative z-10 w-full h-full object-contain object-bottom scale-[1.03] group-hover:scale-[1.06] transition-transform duration-200 select-none"
                />
              </div>
            </button>

            {/* Centered Speech Bubble + Streak Counter */}
            <div className="flex-1 min-w-0 flex flex-col justify-between gap-3">
              <div className="relative bubble-arrow-left rounded-xl border border-[var(--line-strong)] bg-[var(--surface-2)] px-4 py-3.5 min-h-[124px] flex flex-col items-center justify-center text-center gap-1.5">
                <span className="text-xs font-bold uppercase tracking-wider text-[var(--ws-accent-text)]">
                  Tera-Chan
                </span>
                <p className="text-sm sm:text-[15px] leading-relaxed text-[var(--text)] font-medium min-h-[46px] flex items-center justify-center">
                  <span>
                    {displayedText}
                    {isTyping && <span className="typing-cursor" />}
                  </span>
                </p>
              </div>

              <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-2xl font-bold font-mono-tabular text-[var(--text)]">
                    {streak.currentStreak} Hari
                  </span>
                  <StatusPill status={pillStatus} label={pillLabel} />
                </div>
                <div className="text-xs font-mono-tabular text-[var(--muted)]">
                  Rekor terbaik: <strong className="text-[var(--text)]">{streak.bestStreak} hari</strong> (Sabtu–Minggu aman)
                </div>
              </div>
            </div>
          </div>

          <div>
            <div className="text-xs font-semibold text-[var(--text-2)] mb-2">Aktivitas Senin – Minggu (WIB)</div>
            <div className="grid grid-cols-7 gap-1.5">
              {streak.weekStrip.map((day) => (
                <div
                  key={day.dateKey}
                  title={`${day.label} (${day.dateKey})`}
                  className={`rounded-lg border py-2 px-1 text-center space-y-1 ${
                    day.active
                      ? 'bg-[var(--green-bg)] border-[var(--green-line)] text-[var(--green)]'
                      : day.isToday
                        ? 'bg-[var(--ws-accent-soft)] border-[var(--ws-accent-line)] text-[var(--ws-accent-text)]'
                        : day.isWeekend
                          ? 'bg-[var(--control)] border-[var(--line)] text-[var(--muted)] opacity-75'
                          : 'bg-[var(--surface-2)] border-[var(--line)] text-[var(--muted)]'
                  }`}
                >
                  <div className="text-xs font-mono-tabular font-semibold">{day.label}</div>
                  <div className="flex justify-center">
                    <MiniDayShield lit={day.active} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="py-12 text-center text-xs text-[var(--muted)]">Memuat data streak...</div>
      )}
    </SectionCard>
  );
}
