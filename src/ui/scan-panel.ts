import { formatCoverage } from '../core/scoring/coverage';
import { MAX_UPLOAD_CAP, MAX_WINDOW_DAYS, MIN_UPLOAD_CAP, MIN_WINDOW_DAYS } from '../core/settings';
import { formatWindowLabel } from '../core/window';
import type { ToolHost } from '../app/host';
import { el } from './dom';

export function renderScanPanel(host: ToolHost, target: HTMLElement, options?: { variant?: 'compact' | 'full' }): void {
  const variant = options?.variant ?? 'full';
  const snap = host.scan.snapshot();
  const settings = host.getSettings();
  const panel = el('section', { class: variant === 'compact' ? 'ytman-scan ytman-scan-compact' : 'ytman-scan' });
  const progress = snap.progress;
  let detail = 'Not started';
  if (snap.status === 'error') detail = snap.error || 'Scan stopped because of an error';
  else if (snap.phase === 'subs' && (snap.status === 'running' || snap.status === 'paused')) {
    detail = `Loading subscriptions · ${progress.subsFound} channels`;
  } else if (snap.phase === 'history' && (snap.status === 'running' || snap.status === 'paused')) {
    detail = `Reading watch history · ${progress.historyScanned} videos`;
  } else if (snap.phase === 'uploads' && (snap.status === 'running' || snap.status === 'paused')) {
    detail = `Channel uploads ${progress.uploadsDone}/${progress.uploadsTotal}${progress.uploadErrors ? ` · ${progress.uploadErrors} failed` : ''}`;
  } else if (snap.status === 'done' && host.scan.needsDeeperHistory()) {
    detail = `History does not cover this window yet · ${progress.historyScanned} videos scanned`;
  } else if (snap.status === 'done') {
    detail = `Scan complete · ${progress.subsFound} subscriptions`;
    if (progress.uploadErrors) detail += ` · ${progress.uploadErrors} channels failed`;
  } else if (progress.subsFound) {
    detail = `${progress.subsFound} subscriptions saved · scan is not finished`;
  }

  const status = el('p', { class: 'ytman-scan-status' }, [
    snap.status === 'running' ? 'Scanning. ' : snap.status === 'paused' ? 'Paused. ' : '',
    detail,
  ]);

  const primary = el('button', { type: 'button', class: 'ytman-btn ytman-btn-primary' });
  const action = primaryScanAction(host);
  primary.textContent = action.label;
  primary.disabled = action.disabled;
  primary.addEventListener('click', () => action.run());

  if (variant === 'compact') {
    panel.append(primary, status);
    target.replaceChildren(panel);
    return;
  }

  const secondary = el('button', { type: 'button', class: 'ytman-btn' }, ['Start over']);
  const running = snap.status === 'running';
  secondary.disabled = running || host.isBulkRunning() || snap.progress.subsFound === 0;
  secondary.addEventListener('click', () => void confirmFresh(host));

  const coverage = el('p', { class: 'ytman-muted' }, [formatCoverage(snap.coverage)]);
  const depth = labeledNumber('History depth', settings.historyScanLimit, 100, 20000, (value) => host.updateSettings({ historyScanLimit: value }));
  const uploadCap = labeledNumber('Uploads per channel', settings.uploadSafetyCap, MIN_UPLOAD_CAP, MAX_UPLOAD_CAP, (value) =>
    host.updateSettings({ uploadSafetyCap: value }),
  );
  const pace = el('details', { class: 'ytman-details' });
  pace.append(el('summary', {}, ['Scan pace']));
  pace.append(
    el('div', { class: 'ytman-controls' }, [
      labeledNumber('Request delay (ms)', settings.requestDelayMs, 200, 5000, (value) => host.updateSettings({ requestDelayMs: value })),
      labeledNumber('Bulk action delay (ms)', settings.bulkDelayMs, 400, 8000, (value) => host.updateSettings({ bulkDelayMs: value })),
    ]),
  );
  const windowField = rangeField('Time window', settings.windowDays, MIN_WINDOW_DAYS, MAX_WINDOW_DAYS, formatWindowLabel(settings.windowDays, Date.now()), (value) =>
    host.updateSettings({ windowDays: value }),
  );

  panel.append(status, coverage, el('div', { class: 'ytman-row-actions' }, [primary, secondary]), windowField, depth, uploadCap, pace);
  target.replaceChildren(panel);
}

function primaryScanAction(host: ToolHost): { label: string; disabled: boolean; run: () => void } {
  const snap = host.scan.snapshot();
  const running = snap.status === 'running';
  const pausedActive = snap.status === 'paused' && host.scan.isActive();
  if (host.isBulkRunning()) return { label: 'Scan', disabled: true, run: () => {} };
  if (running) return { label: 'Pause', disabled: false, run: () => host.scan.pause() };
  if (pausedActive) return { label: 'Resume', disabled: false, run: () => host.scan.resume() };
  if (snap.phase !== 'done' && (snap.progress.subsFound > 0 || snap.phase !== 'subs')) {
    return { label: 'Resume', disabled: false, run: () => void host.scan.start('resume') };
  }
  if (host.scan.needsDeeperHistory()) return { label: 'Scan more', disabled: false, run: () => void host.scan.scanForWindow() };
  return { label: 'Scan', disabled: false, run: () => void host.scan.scanForWindow() };
}

async function confirmFresh(host: ToolHost): Promise<void> {
  const ok = await host.confirm({
    title: 'Scan again from the start?',
    description: 'This clears the saved subscription, upload, and history scan. Kept channels, dismissals, and “would have watched” marks stay.',
    confirmLabel: 'Scan again',
    danger: true,
  });
  if (ok) await host.scan.restart();
}

function labeledNumber(label: string, value: number, min: number, max: number, onChange: (value: number) => void): HTMLElement {
  const input = el('input', { type: 'number', inputmode: 'numeric', min: String(min), max: String(max), value: String(value) });
  input.addEventListener('change', () => onChange(Number(input.value)));
  return el('label', { class: 'ytman-field' }, [label, input]);
}

function rangeField(label: string, value: number, min: number, max: number, display: string, onChange: (value: number) => void): HTMLElement {
  const input = el('input', { type: 'range', min: String(min), max: String(max), value: String(value), 'aria-label': label });
  const output = el('span', { class: 'ytman-range-value' }, [display]);
  input.addEventListener('input', () => {
    output.textContent = formatWindowLabel(Number(input.value), Date.now());
  });
  input.addEventListener('change', () => onChange(Number(input.value)));
  return el('label', { class: 'ytman-field ytman-field-wide' }, [label, input, output]);
}
