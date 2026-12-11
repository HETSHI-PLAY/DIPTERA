import { AlertTriangle, ShieldAlert, X } from 'lucide-react';
import { useEffect, useState } from 'react';

interface PurgeConfirmModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  targetSummary: string;
  confirmPhrase: string;
  consequences: string[];
  busy?: boolean;
  tone?: 'danger' | 'amber';
  step2Warning?: string;
  ackLabel?: string;
  confirmButtonLabel?: string;
  onConfirm: (phrase: string) => void;
}

export function PurgeConfirmModal({
  open,
  onClose,
  title,
  targetSummary,
  confirmPhrase,
  consequences,
  busy = false,
  tone = 'danger',
  step2Warning = 'Case DFIR-IRIS yang sudah berstatus Closed akan tetap dipertahankan oleh Pre-Delete Guard. Case yang masih terbuka akan dihapus dari DFIR-IRIS dan antrean aktif dihentikan.',
  ackLabel = 'Saya memahami dampak aksi ini dan memastikan target sudah benar.',
  confirmButtonLabel = 'Eksekusi Hapus',
  onConfirm,
}: PurgeConfirmModalProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [acknowledged, setAcknowledged] = useState(false);
  const [typed, setTyped] = useState('');

  useEffect(() => {
    if (open) {
      setStep(1);
      setAcknowledged(false);
      setTyped('');
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onClose]);

  if (!open) return null;

  const phraseMatch = typed.trim() === confirmPhrase;
  const isAmber = tone === 'amber';
  const frameBorder = isAmber ? 'border-[var(--amber-line)]' : 'border-[var(--rose-line)]';
  const headerBg = isAmber ? 'bg-[var(--amber-bg)]' : 'bg-[var(--rose-bg)]';
  const accentText = isAmber ? 'text-[var(--amber)]' : 'text-[var(--rose)]';
  const solidBtn = isAmber ? 'bg-amber-600 hover:bg-amber-500 text-white' : 'bg-[var(--rose)] text-white';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="fixed inset-0 bg-slate-950/55 backdrop-blur-[2px]" onClick={() => !busy && onClose()} />
      <div className={`relative z-10 w-full max-w-lg rounded-2xl border ${frameBorder} bg-[var(--surface)] shadow-2xl overflow-hidden`}>
        <div className={`px-5 py-4 border-b border-[var(--line)] ${headerBg} flex items-start justify-between gap-3`}>
          <div className="flex items-start gap-2.5">
            <ShieldAlert className={`w-5 h-5 ${accentText} shrink-0 mt-0.5`} />
            <div>
              <h3 className={`text-base font-bold ${accentText} font-display`}>{title}</h3>
              <p className="text-xs text-[var(--text-2)] mt-0.5">{targetSummary}</p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Tutup dialog"
            className="p-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface)] text-[var(--text-2)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 3-Step Indicator */}
        <div className="px-5 py-2.5 border-b border-[var(--line)] bg-[var(--surface-2)] flex items-center gap-2 text-xs">
          {[
            [1, '1. Konfirmasi'],
            [2, '2. Verifikasi Dampak'],
            [3, '3. Frasa Keamanan'],
          ].map(([num, lbl]) => (
            <span
              key={num}
              className={`px-2.5 py-1 rounded-full font-medium ${
                step === num
                  ? solidBtn
                  : Number(num) < step
                    ? 'bg-[var(--green-bg)] text-[var(--green)] border border-[var(--green-line)]'
                    : 'bg-[var(--control)] text-[var(--muted)]'
              }`}
            >
              {lbl}
            </span>
          ))}
        </div>

        <div className="p-5 space-y-4">
          {step === 1 && (
            <div className="space-y-3">
              <p className="text-sm text-[var(--text)]">
                Aksi ini bersifat destruktif dan membutuhkan verifikasi tiga langkah (3FA) sebelum dijalankan:
              </p>
              <ul className="space-y-1.5 text-xs text-[var(--text-2)] list-disc pl-5">
                {consequences.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-3">
              <div className="rounded-xl border border-[var(--amber-line)] bg-[var(--amber-bg)] p-3 flex items-start gap-2.5 text-xs text-[var(--amber)]">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{step2Warning}</span>
              </div>
              <label className="flex items-start gap-2.5 p-3 rounded-xl border border-[var(--line-strong)] bg-[var(--surface-2)] cursor-pointer text-xs text-[var(--text)]">
                <input
                  type="checkbox"
                  checked={acknowledged}
                  onChange={(e) => setAcknowledged(e.target.checked)}
                  className="mt-0.5"
                />
                <span>{ackLabel}</span>
              </label>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-2">
              <label className="block text-xs text-[var(--text-2)]">
                Ketik frasa persis berikut untuk konfirmasi akhir:{' '}
                <code className="px-1.5 py-0.5 rounded bg-[var(--rose-bg)] text-[var(--rose)] font-bold">
                  {confirmPhrase}
                </code>
              </label>
              <input
                type="text"
                autoFocus
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder={confirmPhrase}
                className="w-full h-[40px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-sm font-mono-tabular text-[var(--text)]"
              />
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-[var(--line)] bg-[var(--surface-2)] flex items-center justify-between gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={step === 1 ? onClose : () => setStep((s) => (s === 3 ? 2 : 1))}
            className="px-3.5 py-2 rounded-lg border border-[var(--line)] bg-[var(--surface)] text-xs font-medium text-[var(--text-2)]"
          >
            {step === 1 ? 'Batal' : 'Kembali'}
          </button>

          {step < 3 ? (
            <button
              type="button"
              disabled={step === 2 && !acknowledged}
              onClick={() => setStep((s) => (s === 1 ? 2 : 3))}
              className={`px-4 py-2 rounded-lg text-xs font-semibold disabled:opacity-45 ${solidBtn}`}
            >
              Lanjutkan
            </button>
          ) : (
            <button
              type="button"
              disabled={busy || !phraseMatch}
              onClick={() => onConfirm(typed.trim())}
              className={`px-4 py-2 rounded-lg text-xs font-semibold disabled:opacity-45 ${solidBtn}`}
            >
              {busy ? 'Memproses...' : confirmButtonLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
