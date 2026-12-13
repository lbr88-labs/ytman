import { BulkQueue } from '../../core/queue/bulk-queue';
import type { YtmanTool } from '../../app/host';
import { avatar, clear, el, replaceChildrenPreservingScroll } from '../../ui/dom';
import { renderScanPanel } from '../../ui/scan-panel';
import { buildRecommendationRows, type RecommendationRow } from './view-model';

export const subRecommendationsTool: YtmanTool = {
  id: 'sub-recommendations',
  label: 'Discover',
  hint: 'Channels you watch but do not subscribe to',
  mount(container, host) {
    const selected = new Set<string>();
    const subscribing = new Set<string>();
    let includeDismissed = false;
    let timer = 0;
    let listKey = '';

    const rows = (): RecommendationRow[] => {
      const snap = host.scan.snapshot();
      return buildRecommendationRows({
        entries: snap.history,
        subscribedIds: snap.subscribedIds,
        dismissedIds: host.marks.dismissed,
        settings: host.getSettings(),
        now: Date.now(),
        includeDismissed,
      });
    };

    const root = el('div', { class: 'ytman-tool' });
    const scanHost = el('div');
    const note = el('p', { class: 'ytman-note' });
    const minVideos = el('input', { type: 'number', inputmode: 'numeric', min: '1', max: '20' });
    const halfLife = el('input', { type: 'number', inputmode: 'numeric', min: '1', max: '365' });
    const dismissedToggle = el('button', { type: 'button', class: 'ytman-chip' });
    const summary = el('p');
    const selectAll = el('button', { type: 'button', class: 'ytman-btn' });
    const list = el('div', { class: 'ytman-list' });
    const subscribe = el('button', { type: 'button', class: 'ytman-btn ytman-btn-primary' });

    minVideos.addEventListener('change', () => host.updateSettings({ minRecentVideos: Number(minVideos.value) }));
    halfLife.addEventListener('change', () => host.updateSettings({ halfLifeDays: Number(halfLife.value) }));
    dismissedToggle.addEventListener('click', () => {
      includeDismissed = !includeDismissed;
      refresh();
    });
    selectAll.addEventListener('click', () => {
      const visibleIds = rows().filter((row) => !row.dismissed).map((row) => row.channelId);
      const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));
      if (allSelected) for (const id of visibleIds) selected.delete(id);
      else for (const id of visibleIds) selected.add(id);
      refresh();
    });
    subscribe.addEventListener('click', () => void subscribeSelected(rows()));

    root.append(
      scanHost,
      note,
      el('div', { class: 'ytman-controls' }, [
        el('label', { class: 'ytman-field' }, ['Minimum recent videos', minVideos]),
        el('label', { class: 'ytman-field' }, ['Half-life (days)', halfLife]),
        dismissedToggle,
      ]),
      el('div', { class: 'ytman-list-head' }, [summary, selectAll]),
      list,
      el('div', { class: 'ytman-actions' }, [subscribe]),
    );

    function discoverListKey(data: RecommendationRow[]): string {
      const settings = host.getSettings();
      const lines = [
        'discover',
        includeDismissed ? '1' : '0',
        String(settings.minRecentVideos),
        String(settings.halfLifeDays),
        String(settings.windowDays),
        host.isBulkRunning() ? '1' : '0',
        String(data.length),
      ];
      if (!data.length) {
        lines.push(host.scan.snapshot().coverage.scannedCount ? 'scanned' : 'none');
        return lines.join('\n');
      }
      for (const row of data) {
        lines.push(
          [
            row.channelId,
            row.channelName,
            String(row.uniqueVideos),
            String(row.lastWatchedAt),
            row.dismissed ? '1' : '0',
            selected.has(row.channelId) ? '1' : '0',
            subscribing.has(row.channelId) ? '1' : '0',
            row.avatarUrl ?? '',
          ].join('|'),
        );
      }
      return lines.join('\n');
    }

    function refresh() {
      const settings = host.getSettings();
      const data = rows();
      renderScanPanel(host, scanHost);
      note.textContent = `Recommendations use watches from the last ${settings.windowDays} days. A watch today counts fully; a watch one half-life (${settings.halfLifeDays} days) ago counts half as much. Watches outside the window are ignored, so a channel you binged years ago does not rise to the top.`;
      if (document.activeElement !== minVideos) minVideos.value = String(settings.minRecentVideos);
      if (document.activeElement !== halfLife) halfLife.value = String(settings.halfLifeDays);
      dismissedToggle.textContent = includeDismissed ? 'Showing dismissed' : 'Show dismissed';
      dismissedToggle.className = includeDismissed ? 'ytman-chip is-on' : 'ytman-chip';
      dismissedToggle.setAttribute('aria-pressed', includeDismissed ? 'true' : 'false');

      const visibleIds = data.filter((row) => !row.dismissed).map((row) => row.channelId);
      const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));
      summary.textContent = `${data.length} channels · ${selected.size} selected`;
      selectAll.textContent = allSelected ? 'Clear selection' : 'Select all';
      selectAll.disabled = visibleIds.length === 0;
      subscribe.textContent = `Subscribe selected (${selected.size})`;
      subscribe.disabled = selected.size === 0 || host.isBulkRunning();

      const key = discoverListKey(data);
      if (key !== listKey) {
        listKey = key;
        const nodes = data.length ? data.map(renderRow) : [emptyState()];
        replaceChildrenPreservingScroll(list, nodes);
      }
    }

    function emptyState(): HTMLElement {
      const snap = host.scan.snapshot();
      return el('div', { class: 'ytman-empty' }, [
        el('h3', {}, ['No recommendations yet']),
        el('p', {}, [
          snap.coverage.scannedCount
            ? 'Nothing in this window cleared the minimum. Try a longer window or a lower minimum.'
            : 'Scan watch history first. Channels you already subscribe to are left out.',
        ]),
      ]);
    }

    function renderRow(row: RecommendationRow): HTMLElement {
      const checkbox = el('input', { type: 'checkbox', 'aria-label': `Select ${row.channelName}` });
      checkbox.checked = selected.has(row.channelId);
      checkbox.disabled = row.dismissed;
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selected.add(row.channelId);
        else selected.delete(row.channelId);
        refresh();
      });
      const link = el('a', { class: 'ytman-name', href: row.url, target: '_blank', rel: 'noopener noreferrer' }, [row.channelName]);
      const pending = subscribing.has(row.channelId);
      const subscribeOneButton = el('button', { type: 'button', class: 'ytman-btn ytman-btn-primary' }, [pending ? 'Subscribing…' : 'Subscribe']);
      subscribeOneButton.disabled = host.isBulkRunning() || pending;
      subscribeOneButton.addEventListener('click', () => void subscribeOne(row, subscribeOneButton));
      const dismiss = el('button', { type: 'button', class: 'ytman-btn' }, [row.dismissed ? 'Restore' : 'Dismiss']);
      dismiss.addEventListener('click', () => {
        selected.delete(row.channelId);
        if (row.dismissed) void host.marks.restore(row.channelId);
        else {
          void host.marks.dismiss(row.channelId);
          host.notify(`Dismissed ${row.channelName}`, {
            label: 'Undo',
            run: () => void host.marks.restore(row.channelId),
          });
        }
      });
      return el('article', { class: 'ytman-row' }, [
        el('div', { class: 'ytman-row-head' }, [
          el('label', { class: 'ytman-check' }, [checkbox]),
          el('div', { class: 'ytman-identity' }, [
            avatar(row.avatarUrl, row.channelName, 'ytman-avatar'),
            el('div', { class: 'ytman-row-text' }, [
              link,
              el('div', { class: 'ytman-breakdown' }, [`${row.uniqueVideos} recent videos · last watched ${row.lastWatchedLabel}`]),
              el('div', { class: 'ytman-meta' }, [`Recency score ${row.scoreLabel}`]),
            ]),
          ]),
          el('div', { class: 'ytman-row-buttons' }, [subscribeOneButton, dismiss]),
        ]),
      ]);
    }

    async function subscribeOne(row: RecommendationRow, button: HTMLButtonElement) {
      if (subscribing.has(row.channelId) || host.isBulkRunning()) return;
      subscribing.add(row.channelId);
      button.disabled = true;
      button.textContent = 'Subscribing…';
      try {
        await host.session.subscribe(row.channelId);
        await host.scan.noteSubscribed(row.channelId, row.channelName, row.avatarUrl);
        selected.delete(row.channelId);
        host.notify(`Subscribed to ${row.channelName}`);
      } catch (error) {
        host.notify(error instanceof Error ? error.message : 'Could not subscribe');
      } finally {
        subscribing.delete(row.channelId);
        refresh();
      }
    }

    async function subscribeSelected(data: RecommendationRow[]) {
      const chosen = data.filter((row) => selected.has(row.channelId) && !row.dismissed);
      if (!chosen.length) return;
      const confirmed = await host.confirm({
        title: `Subscribe to ${chosen.length} ${chosen.length === 1 ? 'channel' : 'channels'}?`,
        description: 'ytman subscribes through your signed-in YouTube session, one channel at a time.',
        items: chosen.map((row) => row.channelName),
        confirmLabel: `Subscribe to ${chosen.length}`,
      });
      if (!confirmed) return;
      host.setBulkRunning(true);
      refresh();
      const dialog = host.progress('Subscribing');
      const queue = new BulkQueue(chosen, {
        delayMs: host.getSettings().bulkDelayMs,
        worker: async (row) => {
          await host.session.subscribe(row.channelId);
          await host.scan.noteSubscribed(row.channelId, row.channelName, row.avatarUrl);
          selected.delete(row.channelId);
        },
        onProgress: (event) => {
          dialog.setStatus(`${event.index + 1} of ${event.total}: ${event.item.channelName}`);
          dialog.log(`${event.ok ? 'Subscribed' : 'Failed'}: ${event.item.channelName}${event.error ? ` — ${event.error}` : ''}`, event.ok);
        },
      });
      dialog.onStop(() => queue.stop());
      try {
        const results = await queue.run();
        const failed = results.filter((result) => !result.ok).length;
        dialog.setStatus(`Finished. ${results.length - failed} subscribed, ${failed} failed.`);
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
