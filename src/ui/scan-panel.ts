import { formatCoverage } from '../core/scoring/coverage';
import { RECENCY_WINDOWS } from '../core/settings';
import type { ToolHost } from '../app/host';
import { el } from './dom';

export function renderScanPanel(host: ToolHost, target: HTMLElement): void {
  const snap = host.scan.snapshot();
  const settings = host.getSettings();
  const panel = el('section', { class: 'ytman-scan' });
  const progress = snap.progress;
  let detail = 'Not started';
  if (snap.status === 'error') detail = snap.error || 'Scan stopped because of an error';
  else if (snap.phase === 'subs' && (snap.status === 'running' || snap.status === 'paused')) {
    detail = `Loading subscriptions · ${progress.subsFound} channels`;
  } else if (snap.phase === 'history' && (snap.status === 'running' || snap.status === 'paused')) {
    detail = `Reading watch history · ${progress.historyScanned} videos`;
  } else if (snap.phase === 'uploads' && (snap.status === 'running' || snap.status === 'paused')) {
    detail = `Recent uploads ${progress.uploadsDone}/${progress.uploadsTotal}${progress.uploadErrors ? ` · ${progress.uploadErrors} failed` : ''}`;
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
  const coverage = el('p', { class: 'ytman-muted' }, [formatCoverage(snap.coverage)]);

  const primary = el('button', { type: 'button', class: 'ytman-btn ytman-btn-primary' });
  const secondary = el('button', { type: 'button', class: 'ytman-btn' }, ['Start over']);
  const deeper = el('button', { type: 'button', class: 'ytman-btn' }, ['Scan more history']);
  const running = snap.status === 'running';
  const pausedActive = snap.status === 'paused' && host.scan.isActive();
  if (running) {
    primary.textContent = 'Pause';
    primary.addEventListener('click', () => host.scan.pause());
  } else if (pausedActive) {
    primary.textContent = 'Resume';
    primary.addEventListener('click', () => host.scan.resume());
  } else if (snap.phase !== 'done' && (snap.progress.subsFound > 0 || snap.phase !== 'subs')) {
    primary.textContent = 'Resume scan';
    primary.addEventListener('click', () => void host.scan.start('resume'));
  } else if (snap.status === 'done') {
    primary.textContent = 'Scan again';
    primary.addEventListener('click', () => void confirmFresh(host));
  } else {
    primary.textContent = 'Scan subscriptions';
    primary.addEventListener('click', () => void host.scan.start('fresh'));
  }
  if (host.isBulkRunning()) primary.disabled = true;
  secondary.disabled = running || host.isBulkRunning() || snap.progress.subsFound === 0;
  secondary.addEventListener('click', () => void confirmFresh(host));

  const canGoDeeper = Boolean(
    snap.coverage.continuation &&
      !snap.coverage.exhausted &&
      !running &&
      !pausedActive &&
      settings.historyScanLimit > snap.coverage.scannedCount,
  );
  deeper.disabled = !canGoDeeper;
  deeper.title = canGoDeeper ? 'Continue the watch-history scan up to the depth you set' : 'Raise the history depth, or history is already fully scanned';
  deeper.addEventListener('click', () => void host.scan.continueHistory());

  const depth = labeledNumber('History depth', settings.historyScanLimit, 100, 20000, (value) => host.updateSettings({ historyScanLimit: value }));
  const pace = el('details', { class: 'ytman-details' });
  pace.append(el('summary', {}, ['Scan pace']));
  pace.append(
    el('div', { class: 'ytman-controls' }, [
      labeledNumber('Request delay (ms)', settings.requestDelayMs, 200, 5000, (value) => host.updateSettings({ requestDelayMs: value })),
      labeledNumber('Bulk action delay (ms)', settings.bulkDelayMs, 400, 8000, (value) => host.updateSettings({ bulkDelayMs: value })),
    ]),
  );

  panel.append(status, coverage, el('div', { class: 'ytman-row-actions' }, [primary, secondary, deeper]), depth, pace);
  target.replaceChildren(panel);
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

export function recencyWindowControl(current: number, onPick: (days: number) => void): HTMLElement {
  const wrap = el('div', { class: 'ytman-chips', role: 'group', 'aria-label': 'Recency window' });
  for (const days of RECENCY_WINDOWS) {
    const button = el('button', { type: 'button', class: days === current ? 'ytman-chip is-on' : 'ytman-chip', 'aria-pressed': days === current ? 'true' : 'false' }, [
      `${days} days`,
    ]);
    button.addEventListener('click', () => onPick(days));
    wrap.append(button);
  }
  return wrap;
}
