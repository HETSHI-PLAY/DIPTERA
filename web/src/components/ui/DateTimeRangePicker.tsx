import { Calendar, Clock, RotateCcw, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { DayPicker, type DateRange } from 'react-day-picker';
import 'react-day-picker/style.css';

interface DateTimeRangePickerProps {
  from: string; // YYYY-MM-DDTHH:MM (WIB) or ''
  to: string;   // YYYY-MM-DDTHH:MM (WIB) or ''
  onChange: (next: { from: string; to: string }) => void;
  placeholder?: string;
}

function nowWIB(): Date {
  // Represent WIB (UTC+7) wall clock in local Date fields for display/calculation
  const now = new Date();
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
  return new Date(utcMs + 7 * 3600000);
}

function fmtDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function fmtHM(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function splitWIB(val: string): { date?: Date; time: string } {
  const s = (val || '').trim();
  if (!s) return { date: undefined, time: '' };
  const [dPart, tPart] = s.split('T');
  const [y, m, d] = (dPart || '').split('-').map(Number);
  if (!y || !m || !d) return { date: undefined, time: '' };
  return {
    date: new Date(y, m - 1, d),
    time: (tPart || '00:00').slice(0, 5),
  };
}

function fmtLabel(from: string, to: string): string {
  if (!from && !to) return '';
  const f = from ? from.replace('T', ' ') : 'Awal';
  const t = to ? to.replace('T', ' ') : 'Sekarang';
  return `${f} -> ${t} WIB`;
}

export function DateTimeRangePicker({
  from,
  to,
  onChange,
  placeholder = 'Semua Waktu (WIB)',
}: DateTimeRangePickerProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const initialFrom = useMemo(() => splitWIB(from), [from]);
  const initialTo = useMemo(() => splitWIB(to), [to]);

  const [range, setRange] = useState<DateRange | undefined>(() =>
    initialFrom.date || initialTo.date
      ? { from: initialFrom.date, to: initialTo.date ?? initialFrom.date }
      : undefined,
  );
  const [fromTime, setFromTime] = useState(initialFrom.time || '00:00');
  const [toTime, setToTime] = useState(initialTo.time || '23:59');

  useEffect(() => {
    if (!open) return;
    setRange(
      initialFrom.date || initialTo.date
        ? { from: initialFrom.date, to: initialTo.date ?? initialFrom.date }
        : undefined,
    );
    setFromTime(initialFrom.time || '00:00');
    setToTime(initialTo.time || '23:59');
  }, [open, initialFrom, initialTo]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const applyPreset = (kind: '1h' | '6h' | '24h' | 'workday' | 'today' | 'yesterday' | '7d' | '30d') => {
    const end = nowWIB();
    let start = new Date(end.getTime());
    let finalEnd = new Date(end.getTime());

    switch (kind) {
      case '1h':
        start = new Date(end.getTime() - 3600000);
        break;
      case '6h':
        start = new Date(end.getTime() - 6 * 3600000);
        break;
      case '24h':
        start = new Date(end.getTime() - 24 * 3600000);
        break;
      case 'workday': {
        const y = new Date(end.getTime() - 24 * 3600000);
        start = new Date(y.getFullYear(), y.getMonth(), y.getDate(), 17, 0);
        finalEnd = new Date(end.getFullYear(), end.getMonth(), end.getDate(), 17, 0);
        break;
      }
      case 'today':
        start = new Date(end.getFullYear(), end.getMonth(), end.getDate(), 0, 0);
        finalEnd = new Date(end.getFullYear(), end.getMonth(), end.getDate(), 23, 59);
        break;
      case 'yesterday': {
        const y = new Date(end.getTime() - 24 * 3600000);
        start = new Date(y.getFullYear(), y.getMonth(), y.getDate(), 0, 0);
        finalEnd = new Date(y.getFullYear(), y.getMonth(), y.getDate(), 23, 59);
        break;
      }
      case '7d': {
        const s = new Date(end.getTime() - 6 * 24 * 3600000);
        start = new Date(s.getFullYear(), s.getMonth(), s.getDate(), 0, 0);
        finalEnd = new Date(end.getFullYear(), end.getMonth(), end.getDate(), 23, 59);
        break;
      }
      case '30d': {
        const s = new Date(end.getTime() - 29 * 24 * 3600000);
        start = new Date(s.getFullYear(), s.getMonth(), s.getDate(), 0, 0);
        finalEnd = new Date(end.getFullYear(), end.getMonth(), end.getDate(), 23, 59);
        break;
      }
    }

    onChange({
      from: `${fmtDateKey(start)}T${fmtHM(start)}`,
      to: `${fmtDateKey(finalEnd)}T${fmtHM(finalEnd)}`,
    });
    setOpen(false);
  };

  const handleApply = () => {
    const startD = range?.from;
    const endD = range?.to ?? range?.from;
    onChange({
      from: startD ? `${fmtDateKey(startD)}T${fromTime || '00:00'}` : '',
      to: endD ? `${fmtDateKey(endD)}T${toTime || '23:59'}` : '',
    });
    setOpen(false);
  };

  const handleReset = () => {
    setRange(undefined);
    setFromTime('00:00');
    setToTime('23:59');
    onChange({ from: '', to: '' });
    setOpen(false);
  };

  const activeLabel = fmtLabel(from, to);

  return (
    <div ref={rootRef} className="relative">
      <div className="inline-flex items-center">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className={`h-[38px] inline-flex items-center gap-2 px-3 rounded-lg border text-xs transition-colors ${
            activeLabel
              ? 'border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] font-medium'
              : 'border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-[var(--text-2)]'
          }`}
        >
          <Calendar className="w-3.5 h-3.5 shrink-0" />
          <span className="font-mono-tabular whitespace-nowrap">{activeLabel || placeholder}</span>
        </button>
        {activeLabel && (
          <button
            type="button"
            onClick={handleReset}
            aria-label="Reset rentang waktu"
            className="ml-1 h-[38px] w-[38px] inline-flex items-center justify-center rounded-lg border border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--rose-bg)] hover:text-[var(--rose)] text-[var(--muted)]"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {open && (
        <div className="absolute right-0 mt-2 z-50 w-[min(94vw,640px)] rounded-xl border border-[var(--line-strong)] bg-[var(--surface-solid)] backdrop-blur-2xl shadow-2xl overflow-hidden">
          <div className="grid grid-cols-1 md:grid-cols-12">
            {/* Left quick presets panel (Grafana/Datadog style) */}
            <div className="md:col-span-4 border-b md:border-b-0 md:border-r border-[var(--line)] bg-[var(--surface-2)] p-3 flex flex-col gap-1">
              <div className="px-2 py-1 text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
                Preset Cepat (WIB)
              </div>
              {(
                [
                  ['1h', '1 Jam Terakhir'],
                  ['6h', '6 Jam Terakhir'],
                  ['24h', '24 Jam Terakhir'],
                  ['workday', 'Jam Kerja (17:00 – 17:00)'],
                  ['today', 'Hari Ini'],
                  ['yesterday', 'Kemarin'],
                  ['7d', '7 Hari Terakhir'],
                  ['30d', '30 Hari Terakhir'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => applyPreset(key)}
                  className="text-left px-2.5 py-2 rounded-lg text-xs text-[var(--text-2)] hover:bg-[var(--ws-accent-soft)] hover:text-[var(--ws-accent-text)] transition-colors"
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Right calendar + WIB time picker */}
            <div className="md:col-span-8 p-3.5 space-y-3">
              <div className="flex justify-center">
                <DayPicker
                  mode="range"
                  selected={range}
                  onSelect={setRange}
                  className="rdp-glacier"
                  weekStartsOn={1}
                />
              </div>

              <div className="pt-2 border-t border-[var(--line)] grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="flex items-center gap-1 text-xs font-medium text-[var(--muted)]">
                    <Clock className="w-3.5 h-3.5" />
                    Jam Mulai (WIB)
                  </span>
                  <input
                    type="time"
                    value={fromTime}
                    onChange={(e) => setFromTime(e.target.value)}
                    className="w-full h-[36px] px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-xs font-mono-tabular text-[var(--text)]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="flex items-center gap-1 text-xs font-medium text-[var(--muted)]">
                    <Clock className="w-3.5 h-3.5" />
                    Jam Selesai (WIB)
                  </span>
                  <input
                    type="time"
                    value={toTime}
                    onChange={(e) => setToTime(e.target.value)}
                    className="w-full h-[36px] px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-xs font-mono-tabular text-[var(--text)]"
                  />
                </label>
              </div>

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--line)]">
                <button
                  type="button"
                  onClick={handleReset}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-xs text-[var(--text-2)]"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reset
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    className="px-3 py-1.5 rounded-lg border border-[var(--line)] text-xs text-[var(--muted)] hover:text-[var(--text)]"
                  >
                    Batal
                  </button>
                  <button
                    type="button"
                    onClick={handleApply}
                    className="px-3.5 py-1.5 rounded-lg bg-[var(--primary-bg)] hover:bg-[var(--primary-hover)] text-[var(--primary-ink)] text-xs font-semibold"
                  >
                    Terapkan
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
