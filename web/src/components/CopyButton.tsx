import { useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';

interface CopyButtonProps {
  text: string;
  label?: string;
  size?: 'sm' | 'md' | 'lg';
  variant?: 'primary' | 'secondary' | 'ghost' | 'destructive';
  ariaLabel?: string;
}

export function CopyButton({
  text,
  label = 'Salin',
  size = 'sm',
  variant = 'ghost',
  ariaLabel,
}: CopyButtonProps) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  async function handleCopy() {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        ok = true;
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        ta.remove();
      }
    } catch {
      ok = false;
    }

    setStatus(ok ? 'copied' : 'failed');
    timerRef.current = window.setTimeout(() => setStatus('idle'), 2000);
  }

  return (
    <span className="dip-copy-wrap">
      <Button
        type="button"
        size={size}
        variant={variant}
        label={label}
        aria-label={ariaLabel || label}
        onClick={handleCopy}
        data-copied={status === 'copied' ? '' : undefined}
        data-failed={status === 'failed' ? '' : undefined}
      />
      <span className="dip-copy-tip" role="status">
        {status === 'copied' ? 'Tersalin' : status === 'failed' ? 'Gagal salin' : ''}
      </span>
    </span>
  );
}
