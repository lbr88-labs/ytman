import { BulkQueue } from '../../core/queue/bulk-queue';
import { toCsv, toJson } from '../../core/export/table';
import type { QuickFilter, SortKey } from '../../core/types';
import type { YtmanTool } from '../../app/host';
import { avatar, clear, el } from '../../ui/dom';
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
    let filtersOpen = true;
    let timer = 0;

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

    const render = () => {
      const focus = document.activeElement?.getAttribute('data-ytman-focus') ?? '';
      const selection =
        document.activeElement instanceof HTMLInputElement
          ? [document.activeElement.selectionStart, document.activeElement.selectionEnd]
          : null;
      const previousList = container.querySelector('.ytman-list');
      const scroll = previousList?.scrollTop ?? 0;
      paint();
      if (/^[a-z0-9-]+$/.test(focus)) {
        const next = container.querySelector(`[data-ytman-focus="${focus}"]`);
        if (next instanceof HTMLElement) {
          next.focus();
          if (next instanceof HTMLInputElement && selection) next.setSelectionRange(selection[0] ?? 0, selection[1] ?? 0);
        }
      }
      const list = container.querySelector('.ytman-list');
      if (list) list.scrollTop = scroll;
    };

    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(render, 200);
    };

    function paint() {
      const settings = host.getSettings();
      const data = view();
      const root = el('div', { class: 'ytman-tool' });
      const scanHost = el('div');
      root.append(scanHost);
      renderScanPanel(host, scanHost);

      root.append(
        el('p', { class: 'ytman-note' }, [
          'A recent upload counts as skipped only when the scanned watch history shows you did not watch it. Mark “Would have watched” when a video never reached your feed — those do not count as skips. Kept channels stay out of bulk unsubscribe.',
        ]),
      );

      const filters = el('details', { class: 'ytman-details' });
      filters.open = filtersOpen;
      filters.addEventListener('toggle', () => {
        filtersOpen = filters.open;
      });
      filters.append(el('summary', {}, ['Filters and thresholds']));
      const lookback = rangeField('Lookback', settings.lookback, 10, 50, `${settings.lookback} recent videos`, (value) =>
        host.updateSettings({ lookback: value }),
      );
      const minSkipped = rangeField('Minimum skipped', settings.minSkipped, 0, 50, `${settings.minSkipped}`, (value) =>
        host.updateSettings({ minSkipped: value }),
      );
      const minRate = rangeField('Minimum skip rate', settings.minSkipPercent, 0, 100, `${settings.minSkipPercent}%`, (value) =>
        host.updateSettings({ minSkipPercent: value }),
      );
      const inactive = rangeField('Inactive after', settings.inactiveDays, 30, 365, `${settings.inactiveDays} days`, (value) =>
        host.updateSettings({ inactiveDays: value }),
      );
      const sort = el('select', { 'data-ytman-focus': 'sort' });
      for (const option of SORTS) {
        const node = el('option', { value: option.id }, [option.label]);
        if (option.id === settings.sortKey) node.selected = true;
        sort.append(node);
      }
      sort.addEventListener('change', () => {
        const key = sort.value as SortKey;
        host.updateSettings({ sortKey: key, sortDir: key === 'name' ? 'asc' : 'desc' });
      });
      const direction = el('button', { type: 'button', class: 'ytman-btn' }, [settings.sortDir === 'asc' ? 'Low to high' : 'High to low']);
      direction.addEventListener('click', () => host.updateSettings({ sortDir: settings.sortDir === 'asc' ? 'desc' : 'asc' }));
      const search = el('input', {
        type: 'search',
        placeholder: 'Search channels',
        value: settings.query,
        'data-ytman-focus': 'search',
        autocapitalize: 'off',
        autocomplete: 'off',
      });
      search.addEventListener('input', () => host.updateSettings({ query: search.value }));
      const chips = el('div', { class: 'ytman-chips', role: 'group', 'aria-label': 'Quick filters' });
      for (const filter of FILTERS) {
        const button = el(
          'button',
          {
            type: 'button',
            class: settings.quickFilter === filter.id ? 'ytman-chip is-on' : 'ytman-chip',
            'aria-pressed': settings.quickFilter === filter.id ? 'true' : 'false',
          },
          [filter.label],
        );
        button.addEventListener('click', () => host.updateSettings({ quickFilter: filter.id }));
        chips.append(button);
      }
      filters.append(
        el('div', { class: 'ytman-controls' }, [
          lookback,
          minSkipped,
          minRate,
          inactive,
          el('label', { class: 'ytman-field' }, ['Sort', sort]),
          el('label', { class: 'ytman-field' }, ['Direction', direction]),
          el('label', { class: 'ytman-field ytman-field-wide' }, ['Search', search]),
          chips,
        ]),
      );
      root.append(filters);

      const allSelected = data.selectableIds.length > 0 && data.selectableIds.every((id) => selected.has(id));
      const selectAll = el('button', { type: 'button', class: 'ytman-btn' }, [allSelected ? 'Clear selection' : 'Select all matching']);
      selectAll.disabled = data.selectableIds.length === 0;
      selectAll.addEventListener('click', () => {
        if (allSelected) for (const id of data.selectableIds) selected.delete(id);
        else for (const id of data.selectableIds) selected.add(id);
        render();
      });
      root.append(
        el('div', { class: 'ytman-list-head' }, [
          el('p', {}, [`${selected.size} selected · ${data.rows.length} shown · ${data.totalChannels} subscriptions`]),
          selectAll,
        ]),
      );

      const list = el('div', { class: 'ytman-list' });
      if (!data.rows.length) {
        list.append(
          el('div', { class: 'ytman-empty' }, [
            el('h3', {}, [data.totalChannels ? 'Nothing matches these filters' : 'No subscriptions scanned yet']),
            el('p', {}, [
              data.totalChannels
                ? 'Try All, or lower the skip threshold. Kept channels are hidden from Suggested.'
                : 'Scan loads your subscriptions, then watch history, then each channel’s recent uploads. You can pause and come back.',
            ]),
          ]),
        );
      }
      for (const row of data.rows) list.append(renderRow(row));
      root.append(list);

      const exportCsv = el('button', { type: 'button', class: 'ytman-btn' }, [selected.size ? 'Export selected CSV' : 'Export shown CSV']);
      const exportJson = el('button', { type: 'button', class: 'ytman-btn' }, [selected.size ? 'Export selected JSON' : 'Export shown JSON']);
      const eligibleCount = data.rows.filter((row) => selected.has(row.channelId) && row.selectable).length;
      const unsubscribe = el('button', { type: 'button', class: 'ytman-btn ytman-btn-danger' }, [
        `Unsubscribe selected (${eligibleCount})`,
      ]);
      unsubscribe.disabled = eligibleCount === 0 || host.isBulkRunning() || host.scan.snapshot().status === 'running';
      exportCsv.addEventListener('click', () => exportRows('csv'));
      exportJson.addEventListener('click', () => exportRows('json'));
      unsubscribe.addEventListener('click', () => void unsubscribeSelected());
      root.append(el('div', { class: 'ytman-actions' }, [exportCsv, exportJson, unsubscribe]));
      clear(container);
      container.append(root);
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
        render();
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
        render();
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
      const rows = (selected.size ? data.rows.filter((row) => selected.has(row.channelId)) : data.rows).map((row) => exportRowFromChannel(row));
      const contents = kind === 'csv' ? toCsv(rows) : toJson(rows);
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
      render();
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
        render();
      }
    }

    const onRender = () => render();
    container.addEventListener('ytman-render', onRender);
    const unsubScan = host.scan.subscribe(schedule);
    const unsubMarks = host.marks.subscribe(render);
    render();
    return () => {
      window.clearTimeout(timer);
      container.removeEventListener('ytman-render', onRender);
      unsubScan();
      unsubMarks();
    };
  },
};

function rangeField(label: string, value: number, min: number, max: number, display: string, onChange: (value: number) => void): HTMLElement {
  const input = el('input', { type: 'range', min: String(min), max: String(max), value: String(value) });
  const output = el('span', { class: 'ytman-range-value' }, [display]);
  input.addEventListener('change', () => onChange(Number(input.value)));
  input.addEventListener('input', () => {
    output.textContent = label === 'Lookback' ? `${input.value} recent videos` : input.value;
  });
  return el('label', { class: 'ytman-field' }, [label, input, output]);
}
