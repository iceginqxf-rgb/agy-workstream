import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { getAutoRetryLimit } from '../server/workers/runner.js';
import { ModeConfirmDialog } from '../ui/components/ModeConfirmDialog.js';
import { I18nProvider, SUPPORTED_LOCALES, translate, type MessageKey } from '../ui/i18n/index.js';
import { MODES, resolvePendingMode } from '../ui/utils/delegation-mode.js';

describe('resolvePendingMode', () => {
  it('has nothing to confirm without a request or for the current mode', () => {
    for (const { mode } of MODES) {
      assert.equal(resolvePendingMode(mode, null), null);
      assert.equal(resolvePendingMode(mode, mode), null);
    }
  });

  it('returns the requested mode when it differs from the current one', () => {
    for (const current of MODES) {
      for (const requested of MODES.filter((m) => m !== current)) {
        assert.equal(resolvePendingMode(current.mode, requested.mode), requested.mode);
      }
    }
  });
});

describe('MODES', () => {
  it('shows the same auto-retry limits the runner enforces', () => {
    assert.deepEqual(
      MODES.map((m) => [m.mode, m.autoRetries]),
      MODES.map((m) => [m.mode, getAutoRetryLimit(m.mode)])
    );
    assert.deepEqual(MODES.map((m) => m.autoRetries), [0, 1, 2]);
  });
});

describe('ModeConfirmDialog', () => {
  const noop = () => {};

  it('renders an accessible dialog with three trade-offs and two actions in every locale', () => {
    for (const locale of SUPPORTED_LOCALES) {
      for (const info of MODES) {
        const html = renderToStaticMarkup(
          createElement(I18nProvider, {
            rawLocale: locale,
            children: createElement(ModeConfirmDialog, {
              mode: info.mode,
              onConfirm: noop,
              onCancel: noop,
            }),
          })
        );
        // Translated string as React escapes it in markup.
        const text = (key: MessageKey, vars?: Record<string, string | number>) =>
          renderToStaticMarkup(createElement('i', null, translate(locale, key, vars))).slice(3, -4);
        const [research, review, tokens] = info.pointKeys;

        assert.match(html, /^<dialog [^>]*role="dialog"/);
        assert.match(html, /^<dialog [^>]*aria-modal="true"/);
        assert.match(html, /^<dialog [^>]*aria-labelledby="ws-mode-confirm-title"/);
        assert.ok(
          html.includes(
            `id="ws-mode-confirm-title">${text('settings.mode.confirm.title', { mode: translate(locale, info.labelKey) })}</h2>`
          )
        );
        assert.equal(html.match(/<li>/g)?.length, 3);
        assert.ok(html.includes(`<li>${text(tokens)}</li>`));
        assert.ok(html.includes(`<li>${text(info.workerCostKey, { count: info.autoRetries })}</li>`));
        assert.ok(html.includes(`<li><div>${text(research)}</div><div>${text(review)}</div></li>`));
        assert.ok(text(info.workerCostKey, { count: info.autoRetries }).includes(String(info.autoRetries)));
        assert.equal(html.match(/<button /g)?.length, 2);
        assert.ok(
          html.indexOf(`>${text('settings.mode.confirm.cancel')}</button>`) <
            html.indexOf(`>${text('settings.mode.confirm.ok')}</button>`)
        );
        assert.ok(!html.includes('{{'));
      }
    }
  });
});
