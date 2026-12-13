import { BulkQueue } from '../core/queue/bulk-queue';
import { toCsv, toJson } from '../core/export/table';
import { MAX_WINDOW_DAYS, MIN_WINDOW_DAYS } from '../core/settings';
import { formatWindowLabel } from '../core/window';
import type { ToolHost } from '../app/host';
import { discoverSummary, buildRecommendationRows, type RecommendationRow } from '../features/sub-recommendations/view-model';
import { buildCleanerView, exportRowFromChannel, unsubscribeSummary, type CleanerChannelRow } from '../features/sub-cleaner/view-model';
import { avatar, clear, el, replaceChildrenPreservingScroll } from './dom';
import { datedName } from './download';
import { renderScanPanel } from './scan-panel';

type Section = 'unsubscribe' | 'subscribe';

export function mountSimpleDashboard(container: HTMLElement, host: ToolHost): () => void {
  let section: Section = 'unsubscribe';
  const selected = new Set<string>();
  const subscribing = new Set<string>();
  let timer = 0;
  let listKey = '';

  const root = el('div', { class: 'ytman-tool ytman-simple' });
  const scanHost = el('div');
  const windowReadout = el('strong', { 'data-ytman-window': 'true' });
  const windowInput = slider('window', 'Time window', MIN_WINDOW_DAYS, MAX_WINDOW_DAYS);
  const skipReadout = el('strong');
  const skipSummary = el('p', { class: 'ytman-live', 'data-ytman-count': 'unsubscribe', 'aria-live': 'polite' });
  const skipInput = slider('skip', 'Unsubscribe threshold', 0, 100);
  const discoverReadout = el('strong');
  const discoverSummaryEl = el('p', { class: 'ytman-live', 'data-ytman-count': 'discover', 'aria-live': 'polite' });
  const discoverInput = slider('discover', 'Discover threshold', 1, 20);
  const tabUnsub = el('button', { type: 'button', class: 'ytman-tab', role: 'tab' });
  const tabSub = el('button', { type: 'button', class: 'ytman-tab', role: 'tab' });
  const list = el('div', { class: 'ytman-list' });
  const actions = el('div', { class: 'ytman-actions' });

  root.append(
    scanHost,
    el('div', { class: 'ytman-sliders' }, [
      el('label', {}, ['Time window', windowReadout, windowInput]),
      el('label', {}, ['Unsubscribe threshold', skipReadout, skipInput, skipSummary]),
      el('label', {}, ['Discover threshold', discoverReadout, discoverInput, discoverSummaryEl]),
    ]),
    el('div', { class: 'ytman-sections', role: 'tablist', 'aria-label': 'Actions' }, [tabUnsub, tabSub]),
    list,
    actions,
  );

  windowInput.addEventListener('input', () => {
    windowReadout.textContent = formatWindowLabel(Number(windowInput.value), Date.now());
    host.updateSettings({ windowDays: Number(windowInput.value) });
  });
  skipInput.addEventListener('input', () => {
    skipReadout.textContent = `${skipInput.value}%`;
    host.updateSettings({ minSkipPercent: Number(skipInput.value) });
  });
  discoverInput.addEventListener('input', () => {
    discoverReadout.textContent = videoLabel(Number(discoverInput.value));
    host.updateSettings({ minRecentVideos: Number(discoverInput.value) });
  });
  tabUnsub.addEventListener('click', () => {
    section = 'unsubscribe';
    refresh();
  });
  tabSub.addEventListener('click', () => {
    section = 'subscribe';
    refresh();
  });

  function data() {
    const now = Date.now();
    const snap = host.scan.snapshot();
    const settings = host.getSettings();
    const cleaner = buildCleanerView({
      channels: snap.channels,
      videosByChannel: snap.videos,
      watchedIds: snap.watchedIds,
      wouldWatchIds: host.marks.wouldWatch,
      whitelist: host.marks.whitelist,
      coverage: snap.coverage,
      settings,
      now,
    });
    const discover = buildRecommendationRows({
      entries: snap.history,
      subscribedIds: snap.subscribedIds,
      dismissedIds: host.marks.dismissed,
      settings,
      now,
    });
    return { cleaner, discover, settings, snap };
  }

  function syncControls() {
    const settings = host.getSettings();
    const now = Date.now();
    windowReadout.textContent = formatWindowLabel(settings.windowDays, now);
    skipReadout.textContent = `${settings.minSkipPercent}%`;
    discoverReadout.textContent = videoLabel(settings.minRecentVideos);
    if (document.activeElement !== windowInput) windowInput.value = String(settings.windowDays);
    if (document.activeElement !== skipInput) skipInput.value = String(settings.minSkipPercent);
    if (document.activeElement !== discoverInput) discoverInput.value = String(settings.minRecentVideos);
  }

  function refresh() {
    const { cleaner, discover, snap } = data();
    renderScanPanel(host, scanHost, { variant: 'compact' });
    syncControls();
    skipSummary.textContent = unsubscribeSummary(cleaner.unsubscribeCount, cleaner.keptCount);
    discoverSummaryEl.textContent = discoverSummary(discover.length);
    const unsubOn = section === 'unsubscribe';
    tabUnsub.textContent = `To Unsubscribe (${cleaner.unsubscribeCount})`;
    tabSub.textContent = `To Subscribe (${discover.length})`;
    tabUnsub.className = unsubOn ? 'ytman-tab is-on' : 'ytman-tab';
    tabSub.className = unsubOn ? 'ytman-tab' : 'ytman-tab is-on';
    tabUnsub.setAttribute('aria-selected', unsubOn ? 'true' : 'false');
    tabSub.setAttribute('aria-selected', unsubOn ? 'false' : 'true');
    const key = unsubOn ? unsubscribeKey(cleaner, snap.progress.subsFound) : discoverKey(discover);
    if (key !== listKey) {
      const switched = listKey !== '' && listKey.slice(0, listKey.indexOf('\n')) !== key.slice(0, key.indexOf('\n'));
      listKey = key;
      const nodes = unsubOn ? unsubscribeNodes(cleaner, snap.progress.subsFound) : subscribeNodes(discover);
      if (switched) {
        const fragment = document.createDocumentFragment();
        for (const node of nodes) fragment.append(node);
        list.replaceChildren(fragment);
        list.scrollTop = 0;
      } else {
        replaceChildrenPreservingScroll(list, nodes);
      }
    }
    paintActions(cleaner.unsubscribeRows);
  }

  function unsubscribeKey(cleaner: ReturnType<typeof data>['cleaner'], subsFound: number): string {
    const rows = cleaner.unsubscribeRows;
    const lines = ['unsubscribe', String(rows.length)];
    if (!rows.length) {
      lines.push(subsFound ? 'has-subs' : 'no-subs');
      return lines.join('\n');
    }
    for (const row of rows) {
      lines.push(
        [row.channelId, row.name, row.skipPercentLabel, String(row.stats?.watched ?? 0), String(row.stats?.skipped ?? 0), row.avatarUrl ?? '', selected.has(row.channelId) ? '1' : '0'].join(
          '|',
        ),
      );
    }
    return lines.join('\n');
  }

  function discoverKey(rows: RecommendationRow[]): string {
    const lines = ['subscribe', host.isBulkRunning() ? 'busy' : 'ready', String(rows.length)];
    if (!rows.length) {
      lines.push(host.scan.snapshot().coverage.scannedCount ? 'scanned' : 'empty');
      return lines.join('\n');
    }
    for (const row of rows) {
      lines.push(
        [row.channelId, row.channelName, String(row.uniqueVideos), row.avatarUrl ?? '', subscribing.has(row.channelId) ? '1' : '0'].join('|'),
      );
    }
    return lines.join('\n');
  }

  function unsubscribeNodes(cleaner: ReturnType<typeof data>['cleaner'], subsFound: number): HTMLElement[] {
    const rows = cleaner.unsubscribeRows;
    if (!rows.length) {
      return [
        el('div', { class: 'ytman-empty' }, [
          el('h3', {}, [subsFound ? 'No channels at this skip rate' : 'Nothing scanned yet']),
          el('p', {}, [
            subsFound
              ? 'Lower the unsubscribe threshold, or keep dragging until the count looks right.'
              : 'Scan reads subscriptions, watch history, and uploads inside the time window.',
          ]),
        ]),
      ];
    }
    return rows.map(renderUnsubRow);
  }

  function subscribeNodes(rows: RecommendationRow[]): HTMLElement[] {
    if (!rows.length) {
      const scanned = host.scan.snapshot().coverage.scannedCount > 0;
      return [
        el('div', { class: 'ytman-empty' }, [
          el('h3', {}, ['No channels to subscribe to']),
          el('p', {}, [
            scanned
              ? 'Lower the discover threshold to include channels you have watched less often.'
              : 'Scan watch history to find channels you are not subscribed to.',
          ]),
        ]),
      ];
    }
    return rows.map(renderSubRow);
  }

  function renderUnsubRow(row: CleanerChannelRow): HTMLElement {
    const checkbox = el('input', { type: 'checkbox', 'aria-label': `Select ${row.name}` });
    checkbox.checked = selected.has(row.channelId);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selected.add(row.channelId);
      else selected.delete(row.channelId);
      refresh();
    });
    const link = el('a', { class: 'ytman-name', href: row.url, target: '_blank', rel: 'noopener noreferrer' }, [row.name]);
    link.addEventListener('click', (event) => event.stopPropagation());
    const keep = el('button', { type: 'button', class: 'ytman-keep', 'aria-pressed': 'false' }, ['Keep']);
    keep.addEventListener('click', () => {
      selected.delete(row.channelId);
      void host.marks.toggleWhitelist(row.channelId);
    });
    const watched = row.stats?.watched ?? 0;
    const skipped = row.stats?.skipped ?? 0;
    return el('article', { class: 'ytman-row is-suggested' }, [
      el('div', { class: 'ytman-row-head' }, [
        el('label', { class: 'ytman-check' }, [checkbox]),
        el('div', { class: 'ytman-identity' }, [
          avatar(row.avatarUrl, row.name, 'ytman-avatar'),
          el('div', { class: 'ytman-row-text' }, [
            el('div', { class: 'ytman-name-line' }, [link, el('span', { class: 'ytman-pct' }, [row.skipPercentLabel])]),
            el('div', { class: 'ytman-breakdown' }, [`${watched} watched · ${skipped} skipped`]),
          ]),
        ]),
        el('div', { class: 'ytman-row-buttons' }, [keep]),
      ]),
    ]);
  }

  function renderSubRow(row: RecommendationRow): HTMLElement {
    const link = el('a', { class: 'ytman-name', href: row.url, target: '_blank', rel: 'noopener noreferrer' }, [row.channelName]);
    const pending = subscribing.has(row.channelId);
    const subscribe = el('button', { type: 'button', class: 'ytman-btn ytman-btn-primary' }, [pending ? 'Subscribing…' : 'Subscribe']);
    subscribe.disabled = host.isBulkRunning() || pending;
    subscribe.addEventListener('click', () => void subscribeOne(row, subscribe));
    const dismiss = el('button', { type: 'button', class: 'ytman-btn' }, ['Dismiss']);
    dismiss.addEventListener('click', () => {
      void host.marks.dismiss(row.channelId);
      host.notify(`Dismissed ${row.channelName}`, { label: 'Undo', run: () => void host.marks.restore(row.channelId) });
    });
    const watchedLabel = row.uniqueVideos === 1 ? '1 video watched' : `${row.uniqueVideos} videos watched`;
    return el('article', { class: 'ytman-row' }, [
      el('div', { class: 'ytman-row-head ytman-row-discover' }, [
        el('div', { class: 'ytman-identity' }, [
          avatar(row.avatarUrl, row.channelName, 'ytman-avatar'),
          el('div', { class: 'ytman-row-text' }, [link, el('div', { class: 'ytman-breakdown' }, [watchedLabel])]),
        ]),
        el('div', { class: 'ytman-row-buttons' }, [subscribe, dismiss]),
      ]),
    ]);
  }

  function paintActions(rows: CleanerChannelRow[]) {
    if (section !== 'unsubscribe') {
      actions.hidden = true;
      return;
    }
    actions.hidden = false;
    const ids = rows.map((row) => row.channelId);
    const allSelected = ids.length > 0 && ids.every((id) => selected.has(id));
    const selectAll = el('button', { type: 'button', class: 'ytman-btn' }, [allSelected ? 'Clear selection' : 'Select all']);
    selectAll.disabled = ids.length === 0;
    selectAll.addEventListener('click', () => {
      if (allSelected) for (const id of ids) selected.delete(id);
      else for (const id of ids) selected.add(id);
      refresh();
    });
    const chosen = rows.filter((row) => selected.has(row.channelId));
    const unsubscribe = el('button', { type: 'button', class: 'ytman-btn ytman-btn-danger' }, [`Unsubscribe (${chosen.length})`]);
    unsubscribe.disabled = chosen.length === 0 || host.isBulkRunning();
    unsubscribe.addEventListener('click', () => void unsubscribeSelected(rows));
    actions.replaceChildren(selectAll, unsubscribe);
  }

  async function subscribeOne(row: RecommendationRow, button: HTMLButtonElement) {
    if (subscribing.has(row.channelId) || host.isBulkRunning()) return;
    subscribing.add(row.channelId);
    button.disabled = true;
    button.textContent = 'Subscribing…';
    try {
      await host.session.subscribe(row.channelId);
      await host.scan.noteSubscribed(row.channelId, row.channelName, row.avatarUrl);
      host.notify(`Subscribed to ${row.channelName}`);
    } catch (error) {
      host.notify(error instanceof Error ? error.message : 'Could not subscribe');
    } finally {
      subscribing.delete(row.channelId);
      refresh();
    }
  }

  async function unsubscribeSelected(rows: CleanerChannelRow[]) {
    const chosen = rows.filter((row) => selected.has(row.channelId) && !host.marks.whitelist.has(row.channelId));
    if (!chosen.length) {
      host.notify('Select at least one channel.');
      return;
    }
    const confirmed = await host.confirm({
      title: `Unsubscribe from ${chosen.length} ${chosen.length === 1 ? 'channel' : 'channels'}?`,
      description: 'Kept channels are excluded. ytman unsubscribes through your signed-in YouTube session, one channel at a time. You can stop partway through.',
      items: chosen.map((row) => row.name),
      confirmLabel: `Unsubscribe from ${chosen.length}`,
      danger: true,
    });
    if (!confirmed) return;
    host.setBulkRunning(true);
    refresh();
    const dialog = host.progress('Unsubscribing');
    const queue = new BulkQueue(chosen, {
      delayMs: host.getSettings().bulkDelayMs,
      worker: async (row) => {
        if (host.marks.whitelist.has(row.channelId)) throw new Error('This channel is kept.');
        await host.session.unsubscribe(row.channelId, row.unsubscribeParams);
        await host.scan.noteUnsubscribed(row.channelId, Date.now());
        selected.delete(row.channelId);
      },
      onProgress: (event) => {
        dialog.setStatus(`${event.index + 1} of ${event.total}: ${event.item.name}`);
        dialog.log(`${event.ok ? 'Unsubscribed' : 'Failed'}: ${event.item.name}${event.error ? ` — ${event.error}` : ''}`, event.ok);
      },
    });
    dialog.onStop(() => queue.stop());
    try {
      const results = await queue.run();
      const exported = results.map((result) => exportRowFromChannel(result.item, result.ok ? 'unsubscribed' : `error: ${result.error ?? ''}`));
      await host.repo.saveLastExport(exported);
      const failed = results.filter((result) => !result.ok).length;
      dialog.setStatus(`Finished. ${results.length - failed} unsubscribed, ${failed} failed.`);
      dialog.addAction('Export CSV', () => host.exportFile(datedName('ytman-unsubscribed', 'csv'), toCsv(exported), 'text/csv'));
      dialog.addAction('Export JSON', () => host.exportFile(datedName('ytman-unsubscribed', 'json'), toJson(exported), 'application/json'));
    } finally {
      dialog.finish();
      host.setBulkRunning(false);
      refresh();
    }
  }

  const onRender = () => refresh();
  const schedule = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(refresh, 200);
  };
  container.addEventListener('ytman-render', onRender);
  const unsubScan = host.scan.subscribe(schedule);
  const unsubMarks = host.marks.subscribe(refresh);
  clear(container);
  container.append(root);
  refresh();
  return () => {
    window.clearTimeout(timer);
    container.removeEventListener('ytman-render', onRender);
    unsubScan();
    unsubMarks();
  };
}

function slider(name: string, label: string, min: number, max: number): HTMLInputElement {
  return el('input', {
    type: 'range',
    min: String(min),
    max: String(max),
    'aria-label': label,
    'data-ytman-slider': name,
  });
}

function videoLabel(count: number): string {
  return count === 1 ? '1 video' : `${count} videos`;
}
