import { useEffect, useRef, type ReactNode } from 'react';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { Button } from '@astryxdesign/core/Button';

interface NativeDialogProps {
  id?: string;
  isOpen: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  wide?: boolean;
  headerActions?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  closeLabel?: string;
  closeButtonId?: string;
}

export function NativeDialog({
  id,
  isOpen,
  onClose,
  title,
  subtitle,
  wide = false,
  headerActions,
  footer,
  children,
  closeLabel = 'Tutup',
  closeButtonId,
}: NativeDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = `${id || 'dialog'}-title`;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [isOpen]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = '';
      onClose();
    };
    dialog.addEventListener('close', handleClose);

    // Light-dismiss fallback where `closedby="any"` is not natively supported
    let cleanupOutside: (() => void) | null = null;
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      const onDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e) && dialog.open) {
          dialog.close();
        }
        pressedOutside = false;
      };
      dialog.addEventListener('pointerdown', onDown);
      dialog.addEventListener('pointerup', onUp);
      cleanupOutside = () => {
        dialog.removeEventListener('pointerdown', onDown);
        dialog.removeEventListener('pointerup', onUp);
      };
    }

    return () => {
      dialog.removeEventListener('close', handleClose);
      if (cleanupOutside) cleanupOutside();
    };
  }, [onClose]);

  return (
    <dialog
      ref={dialogRef}
      id={id}
      className={`dip-dialog${wide ? ' is-wide' : ''}`}
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="dip-dialog-head">
        <div>
          <Heading level={2} id={titleId}>
            {title}
          </Heading>
          {subtitle ? (
            <Text type="supporting" color="secondary">
              {subtitle}
            </Text>
          ) : null}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {headerActions}
          <Button
            id={closeButtonId}
            type="button"
            variant="ghost"
            size="sm"
            label={closeLabel}
            onClick={() => dialogRef.current?.close()}
          />
        </div>
      </div>
      <div className="dip-dialog-body">{children}</div>
      {footer ? <div className="dip-dialog-foot">{footer}</div> : null}
    </dialog>
  );
}
