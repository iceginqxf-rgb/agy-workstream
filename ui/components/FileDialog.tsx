import React, { useLayoutEffect, useRef } from 'react';
import { MarkdownView } from './MarkdownView';
import { IconClose } from './Icons';
import { useI18n } from '../i18n';

/** Shows a project file in the page, for a host that has no file pane to open. */
export function FileDialog({ path, text, onClose }: { path: string; text: string; onClose: () => void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className="ws-modal ws-file"
      aria-label={path}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <header className="ws-file-head">
        <span className="ws-mono" title={path}>{path.split('/').slice(-2).join('/')}</span>
        <button type="button" className="ws-icon-btn" aria-label={t('app.closeFile')} onClick={onClose}>
          <IconClose />
        </button>
      </header>
      <div className="ws-file-body">
        {/\.(md|markdown)$/i.test(path) ? <MarkdownView text={text} /> : <pre>{text}</pre>}
      </div>
    </dialog>
  );
}
