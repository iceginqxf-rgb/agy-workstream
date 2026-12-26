import React, { useLayoutEffect, useRef } from 'react';
import { useI18n } from '../i18n';
import type { DelegationMode } from '../types';
import { MODES } from '../utils/delegation-mode';
import { ModeBreakdown } from './ModeBreakdown';

export function ModeConfirmDialog({
  mode,
  onConfirm,
  onCancel,
}: {
  mode: DelegationMode;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const pressedBackdrop = useRef(false);

  // Mount-only: the callbacks change identity on every 3s snapshot poll, and
  // reopening would steal focus. Closing before the node is removed returns
  // focus to the trigger.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const info = MODES.find((m) => m.mode === mode)!;

  return (
    <dialog
      ref={ref}
      className="ws-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ws-mode-confirm-title"
      aria-describedby="ws-mode-confirm-points"
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
      // A text selection dragged out of the body also clicks the dialog, so
      // require the press to start on the backdrop too.
      onMouseDown={(e) => {
        pressedBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (pressedBackdrop.current && e.target === e.currentTarget) onCancel();
      }}
    >
      <div className="ws-modal-body">
        <h2 className="ws-modal-title" id="ws-mode-confirm-title">
          {t('settings.mode.confirm.title', { mode: t(info.labelKey) })}
        </h2>
        <ModeBreakdown mode={mode} id="ws-mode-confirm-points" />
        {/* Cancel comes first so showModal() gives it the initial focus. */}
        <div className="ws-modal-actions">
          <button type="button" className="ws-btn" onClick={onCancel}>
            {t('settings.mode.confirm.cancel')}
          </button>
          <button type="button" className="ws-btn primary" onClick={onConfirm}>
            {t('settings.mode.confirm.ok')}
          </button>
        </div>
      </div>
    </dialog>
  );
}
