import { BulkQueue } from '../../core/queue/bulk-queue';
import { toCsv, toJson } from '../../core/export/table';
import type { QuickFilter, SortKey } from '../../core/types';
import type { YtmanTool } from '../../app/host';
import { avatar, clear, el, replaceChildrenPreservingScroll } from '../../ui/dom';
import { datedName } from '../../ui/download';
import { renderScanPanel } from '../../ui/scan-panel';
import { buildCleanerView, exportRowFromChannel, type CleanerChannelRow, type CleanerView } from './view-model';

const FILTERS: { id: QuickFilter; label: string }[] = [
  { id: 'suggested', label: 'Suggested' },
  { id: 'all', label: 'All' },
  { id: 'zero_watched', label: '0 watched' },
  { id: 'inactive', label: 'Inactive' },
  { id: 'whitelisted', label: 'Kept' },
];

const SORTS: { id: SortKey; label: string }[] = [
  { id: 'skipCount', label: 'Skip count' },
  { id: 'skipRate', label: 'Skip rate' },
  { id: 'watched', label: 'Watched count' },
  { id: 'latestUpload', label: 'Latest upload' },
  { id: 'name', label: 'Channel name' },
];

const STATUS_LABEL: Record<string, string> = {
  watched: 'Watched',
  would_watch: 'Would watch',
  skipped: 'Unwatched',
  unknown: 'Not in scanned history',
};

export const subCleanerTool: YtmanTool = {
  id: 'sub-cleaner',
  label: 'Subscriptions',
  hint: 'Find channels you keep skipping',
  mount(container, host) {
    const expanded = new Set<string>();
    const selected = new Set<string>();
    let timer = 0;
    let listKey = '';

    const view = (): CleanerView => {
      const snap = host.scan.snapshot();
      return buildCleanerView({
        channels: snap.channels,
        videosByChannel: snap.videos,
        watchedIds: snap.watchedIds,
        wouldWatchIds: host.marks.wouldWatch,
        whitelist: host.marks.whitelist,
        coverage: snap.coverage,
        settings: host.getSettings(),
        now: Date.now(),
      });
    };

    const root = el('div', { class: 'ytman-tool' });
    const scanHost = el('div');
    const minSkipped = rangeControl('Minimum skipped', 0, 50, (value) => host.updateSettings({ minSkipped: value }));
    const minRate = rangeControl('Minimum skip rate', 0, 100, (value) => host.updateSettings({ minSkipPercent: value }));
    const inactive = rangeControl('Inactive after', 30, 365, (value) => host.updateSettings({ inactiveDays: value }));
    const sort = el('select', { 'data-ytman-focus': 'sort' });
    for (const option of SORTS) sort.append(el('option', { value: option.id }, [option.label]));
    sort.addEventListener('change', () => {
      const key = sort.value as SortKey;
      host.updateSettings({ sortKey: key, sortDir: key === 'name' ? 'asc' : 'desc' });
    });
    const direction = el('button', { type: 'button', class: 'ytman-btn' });
    direction.addEventListener('click', () => host.updateSettings({ sortDir: host.getSettings().sortDir === 'asc' ? 'desc' : 'asc' }));
    const search = el('input', {
      type: 'search',
      placeholder: 'Search channels',
      'data-ytman-focus': 'search',
      autocapitalize: 'off',
      autocomplete: 'off',
    });
    search.addEventListener('input', () => host.updateSettings({ query: search.value }));
    const chips = new Map<QuickFilter, HTMLButtonElement>();
    const chipRow = el('div', { class: 'ytman-chips', role: 'group', 'aria-label': 'Quick filters' });
    for (const filter of FILTERS) {
      const button = el('button', { type: 'button', class: 'ytman-chip' }, [filter.label]);
      button.addEventListener('click', () => host.updateSettings({ quickFilter: filter.id }));
      chips.set(filter.id, button);
      chipRow.append(button);
    }
    const filters = el('details', { class: 'ytman-details' });
    filters.open = true;
    filters.append(
      el('summary', {}, ['Filters and thresholds']),
      el('div', { class: 'ytman-controls' }, [
        minSkipped.root,
        minRate.root,
        inactive.root,
        el('label', { class: 'ytman-field' }, ['Sort', sort]),
        el('label', { class: 'ytman-field' }, ['Direction', direction]),
        el('label', { class: 'ytman-field ytman-field-wide' }, ['Search', search]),
        chipRow,
      ]),
    );
    const summary = el('p');
    const selectAll = el('button', { type: 'button', class: 'ytman-btn' });
    selectAll.addEventListener('click', () => {
      const data = view();
      const allSelected = data.selectableIds.length > 0 && data.selectableIds.every((id) => selected.has(id));
      if (allSelected) for (const id of data.selectableIds) selected.delete(id);
      else for (const id of data.selectableIds) selected.add(id);
      refresh();
    });
    const list = el('div', { class: 'ytman-list' });
    const exportCsv = el('button', { type: 'button', class: 'ytman-btn' });
    const exportJson = el('button', { type: 'button', class: 'ytman-btn' });
    const unsubscribe = el('button', { type: 'button', class: 'ytman-btn ytman-btn-danger' });
    exportCsv.addEventListener('click', () => exportRows('csv'));
    exportJson.addEventListener('click', () => exportRows('json'));
    unsubscribe.addEventListener('click', () => void unsubscribeSelected());
    root.append(
      scanHost,
      el('p', { class: 'ytman-note' }, [
        'A recent upload counts as skipped only when the scanned watch history shows you did not watch it. Mark “Would have watched” when a video never reached your feed — those do not count as skips. Kept channels stay out of bulk unsubscribe.',
      ]),
      filters,
      el('div', { class: 'ytman-list-head' }, [summary, selectAll]),
      list,
      el('div', { class: 'ytman-actions' }, [exportCsv, exportJson, unsubscribe]),
    );

    function listSignature(data: CleanerView): string {
      const lines = [data.totalChannels ? 'channels' : 'none', String(data.rows.length)];
      for (const row of data.rows) {
        lines.push(
          [
            row.channelId,
            row.name,
            row.skipPercentLabel,
            row.breakdown,
            row.latestUploadLabel,
            row.whitelisted ? '1' : '0',
            row.suggested ? '1' : '0',
            row.selectable ? '1' : '0',
            selected.has(row.channelId) ? '1' : '0',
            expanded.has(row.channelId) ? '1' : '0',
            row.avatarUrl ?? '',
            row.error ?? '',
          ].join('|'),
        );
        if (!expanded.has(row.channelId)) continue;
        for (const video of row.videos) {
          lines.push([video.videoId, video.title, video.status, video.wouldWatch ? '1' : '0', video.publishedLabel, video.thumbnailUrl ?? ''].join('|'));
        }
      }
      return lines.join('\n');
    }

    function refresh() {
      const settings = host.getSettings();
      const data = view();
      renderScanPanel(host, scanHost);
      syncRange(minSkipped, settings.minSkipped, String(settings.minSkipped));
      syncRange(minRate, settings.minSkipPercent, `${settings.minSkipPercent}%`);
      syncRange(inactive, settings.inactiveDays, `${settings.inactiveDays} days`);
      if (document.activeElement !== sort) sort.value = settings.sortKey;
      direction.textContent = settings.sortDir === 'asc' ? 'Low to high' : 'High to low';
      if (document.activeElement !== search) search.value = settings.query;
      for (const filter of FILTERS) {
        const button = chips.get(filter.id);
        if (!button) continue;
        const on = settings.quickFilter === filter.id;
        button.className = on ? 'ytman-chip is-on' : 'ytman-chip';
        button.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      const allSelected = data.selectableIds.length > 0 && data.selectableIds.every((id) => selected.has(id));
      summary.textContent = `${selected.size} selected · ${data.rows.length} shown · ${data.totalChannels} subscriptions`;
      selectAll.textContent = allSelected ? 'Clear selection' : 'Select all matching';
      selectAll.disabled = data.selectableIds.length === 0;
      exportCsv.textContent = selected.size ? 'Export selected CSV' : 'Export shown CSV';
      exportJson.textContent = selected.size ? 'Export selected JSON' : 'Export shown JSON';
      const eligibleCount = data.rows.filter((row) => selected.has(row.channelId) && row.selectable).length;
      unsubscribe.textContent = `Unsubscribe selected (${eligibleCount})`;
      unsubscribe.disabled = eligibleCount === 0 || host.isBulkRunning() || host.scan.snapshot().status === 'running';

      const key = listSignature(data);
      if (key !== listKey) {
        listKey = key;
        const nodes = data.rows.length ? data.rows.map(renderRow) : [emptyState(data)];
        replaceChildrenPreservingScroll(list, nodes);
      }
    }

    function emptyState(data: CleanerView): HTMLElement {
      return el('div', { class: 'ytman-empty' }, [
        el('h3', {}, [data.totalChannels ? 'Nothing matches these filters' : 'No subscriptions scanned yet']),
        el('p', {}, [
          data.totalChannels
            ? 'Try All, or lower the skip threshold. Kept channels are hidden from Suggested.'
            : 'Scan loads your subscriptions, then watch history, then each channel’s recent uploads. You can pause and come back.',
        ]),
      ]);
    }

    function renderRow(row: CleanerChannelRow): HTMLElement {
      const article = el('article', { class: `ytman-row${row.whitelisted ? ' is-kept' : ''}${row.suggested ? ' is-suggested' : ''}` });
      const checkbox = el('input', { type: 'checkbox', 'aria-label': `Select ${row.name}` });
      checkbox.checked = selected.has(row.channelId);
      checkbox.disabled = !row.selectable;
      checkbox.addEventListener('change', () => {
        if (!row.selectable) return;
        if (checkbox.checked) selected.add(row.channelId);
        else selected.delete(row.channelId);
        refresh();
      });
      const link = el('a', { class: 'ytman-name', href: row.url, target: '_blank', rel: 'noopener noreferrer' }, [row.name]);
      link.addEventListener('click', (event) => event.stopPropagation());
      const open = expanded.has(row.channelId);
      const toggle = el('button', { type: 'button', class: 'ytman-expand', 'aria-expanded': open ? 'true' : 'false' }, [
        open ? 'Hide videos' : 'Recent videos',
      ]);
      toggle.addEventListener('click', () => {
        if (open) expanded.delete(row.channelId);
        else expanded.add(row.channelId);
        refresh();
      });
      const keep = el('button', { type: 'button', class: 'ytman-keep', 'aria-pressed': row.whitelisted ? 'true' : 'false' }, [
        row.whitelisted ? 'Kept' : 'Keep',
      ]);
      keep.addEventListener('click', () => {
        if (!host.marks.whitelist.has(row.channelId)) selected.delete(row.channelId);
        void host.marks.toggleWhitelist(row.channelId);
      });
      const head = el('div', { class: 'ytman-row-head' }, [
        el('label', { class: 'ytman-check' }, [checkbox]),
        avatar(row.avatarUrl, row.name, 'ytman-avatar'),
        el('div', { class: 'ytman-row-text' }, [
          el('div', { class: 'ytman-name-line' }, [link, el('span', { class: 'ytman-pct' }, [row.skipPercentLabel])]),
          el('div', { class: 'ytman-breakdown' }, [row.breakdown]),
          el('div', { class: 'ytman-meta' }, [`Latest upload: ${row.latestUploadLabel}`]),
        ]),
        el('div', { class: 'ytman-row-buttons' }, [keep, toggle]),
      ]);
      article.append(head);
      if (!open) return article;
      const videos = el('div', { class: 'ytman-videos' });
      if (!row.videos.length) {
        videos.append(el('p', { class: 'ytman-muted' }, [row.error || 'No videos in this window.']));
      }
      for (const video of row.videos) {
        const title = el('a', { href: video.url, target: '_blank', rel: 'noopener noreferrer', class: 'ytman-video-title' }, [video.title]);
        const badge = el('span', { class: `ytman-badge ytman-badge-${video.status}` }, [STATUS_LABEL[video.status] ?? video.status]);
        const body = el('div', { class: 'ytman-video-body' }, [
          title,
          el('div', { class: 'ytman-video-meta' }, [el('span', {}, [video.publishedLabel]), badge]),
        ]);
        if (video.status !== 'watched') {
          const mark = el(
            'button',
            { type: 'button', class: 'ytman-btn ytman-would', 'aria-pressed': video.wouldWatch ? 'true' : 'false' },
            ['Would have watched'],
          );
          mark.addEventListener('click', () => void host.marks.toggleWouldWatch(video.videoId));
          body.append(mark);
        }
        videos.append(el('div', { class: 'ytman-video' }, [avatar(video.thumbnailUrl, video.title, 'ytman-thumb'), body]));
      }
      article.append(videos);
      return article;
    }

    function chosenRows(): CleanerChannelRow[] {
      const data = view();
      return data.rows.filter((row) => selected.has(row.channelId) && !row.whitelisted && !host.marks.whitelist.has(row.channelId));
    }

    function exportRows(kind: 'csv' | 'json') {
      const data = view();
      const exported = (selected.size ? data.rows.filter((row) => selected.has(row.channelId)) : data.rows).map((row) => exportRowFromChannel(row));
      const contents = kind === 'csv' ? toCsv(exported) : toJson(exported);
      host.exportFile(datedName('ytman-channels', kind), contents, kind === 'csv' ? 'text/csv' : 'application/json');
    }

    async function unsubscribeSelected() {
      if (host.scan.snapshot().status === 'running') {
        host.notify('Pause the scan before unsubscribing.');
        return;
      }
      const chosen = chosenRows();
      if (!chosen.length) {
        host.notify('Select at least one channel that is not kept.');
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

    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, 200);
    };
    const onRender = () => refresh();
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
  },
};

function rangeControl(
  label: string,
  min: number,
  max: number,
  onChange: (value: number) => void,
): { root: HTMLElement; input: HTMLInputElement; output: HTMLElement } {
  const input = el('input', { type: 'range', min: String(min), max: String(max) });
  const output = el('span', { class: 'ytman-range-value' });
  input.addEventListener('change', () => onChange(Number(input.value)));
  input.addEventListener('input', () => {
    output.textContent = input.value;
  });
  return { root: el('label', { class: 'ytman-field' }, [label, input, output]), input, output };
}

function syncRange(control: { input: HTMLInputElement; output: HTMLElement }, value: number, display: string): void {
  const editing = document.activeElement === control.input && Number(control.input.value) !== value;
  if (editing) return;
  control.input.value = String(value);
  control.output.textContent = display;
}
