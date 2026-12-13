import { formatCoverage } from '../core/scoring/coverage';
import { MAX_UPLOAD_CAP, MAX_WINDOW_DAYS, MIN_UPLOAD_CAP, MIN_WINDOW_DAYS } from '../core/settings';
import { formatWindowLabel } from '../core/window';
import type { ScanSnapshot } from '../app/scan-service';
import type { ToolHost } from '../app/host';
import { el } from './dom';

export function renderScanPanel(host: ToolHost, target: HTMLElement, options?: { variant?: 'compact' | 'full' }): void {
  const variant = options?.variant ?? 'full';
  const existing = target.firstElementChild;
  if (existing instanceof HTMLElement && existing.classList.contains('ytman-scan') && existing.dataset.variant === variant) {
    patchScanPanel(host, existing);
    return;
  }
  target.replaceChildren(buildScanPanel(host, variant));
}

function scanStatusText(host: ToolHost, snap: ScanSnapshot): string {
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
  const prefix = snap.status === 'running' ? 'Scanning. ' : snap.status === 'paused' ? 'Paused. ' : '';
  return prefix + detail;
}

function patchScanPanel(host: ToolHost, panel: HTMLElement): void {
  const snap = host.scan.snapshot();
  const settings = host.getSettings();
  const status = panel.querySelector('[data-ytman-scan="status"]');
  if (status) status.textContent = scanStatusText(host, snap);
  const primary = panel.querySelector('[data-ytman-scan="primary"]');
  if (primary instanceof HTMLButtonElement) {
    const action = primaryScanAction(host);
    primary.textContent = action.label;
    primary.disabled = action.disabled;
  }
  if (panel.dataset.variant === 'compact') return;

  const secondary = panel.querySelector('[data-ytman-scan="secondary"]');
  if (secondary instanceof HTMLButtonElement) {
    secondary.disabled = snap.status === 'running' || host.isBulkRunning() || snap.progress.subsFound === 0;
  }
  const coverage = panel.querySelector('[data-ytman-scan="coverage"]');
  if (coverage) coverage.textContent = formatCoverage(snap.coverage);
  syncNumber(panel, 'history', settings.historyScanLimit);
  syncNumber(panel, 'uploads', settings.uploadSafetyCap);
  syncNumber(panel, 'request', settings.requestDelayMs);
  syncNumber(panel, 'bulk', settings.bulkDelayMs);
  const windowInput = panel.querySelector('[data-ytman-scan="window"]');
  const windowValue = panel.querySelector('[data-ytman-scan="window-value"]');
  if (windowInput instanceof HTMLInputElement) {
    const editing = document.activeElement === windowInput && Number(windowInput.value) !== settings.windowDays;
    if (!editing) {
      windowInput.value = String(settings.windowDays);
      if (windowValue) windowValue.textContent = formatWindowLabel(settings.windowDays, Date.now());
    }
  }
}

function syncNumber(panel: HTMLElement, key: string, value: number): void {
  const input = panel.querySelector(`[data-ytman-scan="${key}"]`);
  if (!(input instanceof HTMLInputElement)) return;
  if (document.activeElement === input && Number(input.value) !== value) return;
  input.value = String(value);
}

function buildScanPanel(host: ToolHost, variant: 'compact' | 'full'): HTMLElement {
  const panel = el('section', { class: variant === 'compact' ? 'ytman-scan ytman-scan-compact' : 'ytman-scan' });
  panel.dataset.variant = variant;
  const status = el('p', { class: 'ytman-scan-status', 'data-ytman-scan': 'status' });
  const primary = el('button', { type: 'button', class: 'ytman-btn ytman-btn-primary', 'data-ytman-scan': 'primary' });
  primary.addEventListener('click', () => primaryScanAction(host).run());

  if (variant === 'compact') {
    panel.append(primary, status);
    patchScanPanel(host, panel);
    return panel;
  }

  const secondary = el('button', { type: 'button', class: 'ytman-btn', 'data-ytman-scan': 'secondary' }, ['Start over']);
  secondary.addEventListener('click', () => void confirmFresh(host));
  const coverage = el('p', { class: 'ytman-muted', 'data-ytman-scan': 'coverage' });
  const depth = labeledNumber('History depth', 'history', 100, 20000, (value) => host.updateSettings({ historyScanLimit: value }));
  const uploadCap = labeledNumber('Uploads per channel', 'uploads', MIN_UPLOAD_CAP, MAX_UPLOAD_CAP, (value) => host.updateSettings({ uploadSafetyCap: value }));
  const pace = el('details', { class: 'ytman-details' });
  pace.append(el('summary', {}, ['Scan pace']));
  pace.append(
    el('div', { class: 'ytman-controls' }, [
      labeledNumber('Request delay (ms)', 'request', 200, 5000, (value) => host.updateSettings({ requestDelayMs: value })),
      labeledNumber('Bulk action delay (ms)', 'bulk', 400, 8000, (value) => host.updateSettings({ bulkDelayMs: value })),
    ]),
  );
  const windowField = rangeField('Time window', (value) => host.updateSettings({ windowDays: value }));
  panel.append(status, coverage, el('div', { class: 'ytman-row-actions' }, [primary, secondary]), windowField, depth, uploadCap, pace);
  patchScanPanel(host, panel);
  return panel;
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

function labeledNumber(label: string, key: string, min: number, max: number, onChange: (value: number) => void): HTMLElement {
  const input = el('input', {
    type: 'number',
    inputmode: 'numeric',
    min: String(min),
    max: String(max),
    'data-ytman-scan': key,
  });
  input.addEventListener('change', () => onChange(Number(input.value)));
  return el('label', { class: 'ytman-field' }, [label, input]);
}

function rangeField(label: string, onChange: (value: number) => void): HTMLElement {
  const input = el('input', { type: 'range', min: String(MIN_WINDOW_DAYS), max: String(MAX_WINDOW_DAYS), 'aria-label': label, 'data-ytman-scan': 'window' });
  const output = el('span', { class: 'ytman-range-value', 'data-ytman-scan': 'window-value' });
  input.addEventListener('input', () => {
    output.textContent = formatWindowLabel(Number(input.value), Date.now());
  });
  input.addEventListener('change', () => onChange(Number(input.value)));
  return el('label', { class: 'ytman-field ytman-field-wide' }, [label, input, output]);
}
