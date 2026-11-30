import { useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';

interface DoubleConfirmButtonProps {
  id?: string;
  label: string;
  armedLabel: string;
  variant?: 'primary' | 'secondary' | 'ghost' | 'destructive';
  size?: 'sm' | 'md' | 'lg';
  isDisabled?: boolean;
  onConfirm: () => void | Promise<void>;
}

export function DoubleConfirmButton({
  id,
  label,
  armedLabel,
  variant = 'destructive',
  size = 'sm',
  isDisabled = false,
  onConfirm,
}: DoubleConfirmButtonProps) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  async function handleClick() {
    if (!armed) {
      setArmed(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setArmed(false), 5000);
      return;
    }
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    setArmed(false);
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button
      id={id}
      type="button"
      size={size}
      variant={armed ? 'destructive' : variant}
      label={armed ? armedLabel : label}
      isDisabled={isDisabled}
      isLoading={busy}
      onClick={handleClick}
    />
  );
}
