import { BulkQueue } from '../../core/queue/bulk-queue';
import type { YtmanTool } from '../../app/host';
import { avatar, clear, el } from '../../ui/dom';
import { recencyWindowControl, renderScanPanel } from '../../ui/scan-panel';
import { buildRecommendationRows, type RecommendationRow } from './view-model';

export const subRecommendationsTool: YtmanTool = {
  id: 'sub-recommendations',
  label: 'Discover',
  hint: 'Channels you watch but do not subscribe to',
  mount(container, host) {
    const selected = new Set<string>();
    let includeDismissed = false;
    let timer = 0;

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

    const render = () => paint();
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(render, 200);
    };

    function paint() {
      const settings = host.getSettings();
      const data = rows();
      const root = el('div', { class: 'ytman-tool' });
      const scanHost = el('div');
      root.append(scanHost);
      renderScanPanel(host, scanHost);
      root.append(
        el('p', { class: 'ytman-note' }, [
          `Recommendations use watches from the last ${settings.recencyWindowDays} days. A watch today counts fully; a watch one half-life (${settings.halfLifeDays} days) ago counts half as much. Watches outside the window are ignored, so a channel you binged years ago does not rise to the top.`,
        ]),
      );

      const minVideos = el('input', {
        type: 'number',
        inputmode: 'numeric',
        min: '1',
        max: '50',
        value: String(settings.minRecentVideos),
      });
      minVideos.addEventListener('change', () => host.updateSettings({ minRecentVideos: Number(minVideos.value) }));
      const halfLife = el('input', {
        type: 'number',
        inputmode: 'numeric',
        min: '1',
        max: '365',
        value: String(settings.halfLifeDays),
      });
      halfLife.addEventListener('change', () => host.updateSettings({ halfLifeDays: Number(halfLife.value) }));
      const dismissedToggle = el('button', { type: 'button', class: includeDismissed ? 'ytman-chip is-on' : 'ytman-chip', 'aria-pressed': includeDismissed ? 'true' : 'false' }, [
        includeDismissed ? 'Showing dismissed' : 'Show dismissed',
      ]);
      dismissedToggle.addEventListener('click', () => {
        includeDismissed = !includeDismissed;
        render();
      });
      root.append(
        el('div', { class: 'ytman-block' }, [
          el('span', { class: 'ytman-label' }, ['Recency window']),
          recencyWindowControl(settings.recencyWindowDays, (days) => host.updateSettings({ recencyWindowDays: days })),
        ]),
        el('div', { class: 'ytman-controls' }, [
          el('label', { class: 'ytman-field' }, ['Minimum recent videos', minVideos]),
          el('label', { class: 'ytman-field' }, ['Half-life (days)', halfLife]),
          dismissedToggle,
        ]),
      );

      const visibleIds = data.filter((row) => !row.dismissed).map((row) => row.channelId);
      const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));
      const selectAll = el('button', { type: 'button', class: 'ytman-btn' }, [allSelected ? 'Clear selection' : 'Select all']);
      selectAll.disabled = visibleIds.length === 0;
      selectAll.addEventListener('click', () => {
        if (allSelected) for (const id of visibleIds) selected.delete(id);
        else for (const id of visibleIds) selected.add(id);
        render();
      });
      root.append(el('div', { class: 'ytman-list-head' }, [el('p', {}, [`${data.length} channels · ${selected.size} selected`]), selectAll]));

      const list = el('div', { class: 'ytman-list' });
      if (!data.length) {
        const snap = host.scan.snapshot();
        list.append(
          el('div', { class: 'ytman-empty' }, [
            el('h3', {}, ['No recommendations yet']),
            el('p', {}, [
              snap.coverage.scannedCount
                ? 'Nothing in this window cleared the minimum. Try a longer window or a lower minimum.'
                : 'Scan watch history first. Channels you already subscribe to are left out.',
            ]),
          ]),
        );
      }
      for (const row of data) list.append(renderRow(row));
      root.append(list);

      const subscribe = el('button', { type: 'button', class: 'ytman-btn ytman-btn-primary' }, [`Subscribe selected (${selected.size})`]);
      subscribe.disabled = selected.size === 0 || host.isBulkRunning() || host.scan.snapshot().status === 'running';
      subscribe.addEventListener('click', () => void subscribeSelected(data));
      root.append(el('div', { class: 'ytman-actions' }, [subscribe]));
      clear(container);
      container.append(root);
    }

    function renderRow(row: RecommendationRow): HTMLElement {
      const checkbox = el('input', { type: 'checkbox', 'aria-label': `Select ${row.channelName}` });
      checkbox.checked = selected.has(row.channelId);
      checkbox.disabled = row.dismissed;
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selected.add(row.channelId);
        else selected.delete(row.channelId);
        render();
      });
      const link = el('a', { class: 'ytman-name', href: row.url, target: '_blank', rel: 'noopener noreferrer' }, [row.channelName]);
      const subscribe = el('button', { type: 'button', class: 'ytman-btn ytman-btn-primary' }, ['Subscribe']);
      subscribe.disabled = host.isBulkRunning();
      subscribe.addEventListener('click', () => void subscribeOne(row, subscribe));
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
          avatar(row.avatarUrl, row.channelName, 'ytman-avatar'),
          el('div', { class: 'ytman-row-text' }, [
            link,
            el('div', { class: 'ytman-breakdown' }, [`${row.uniqueVideos} recent videos · last watched ${row.lastWatchedLabel}`]),
            el('div', { class: 'ytman-meta' }, [`Recency score ${row.scoreLabel}`]),
          ]),
          el('div', { class: 'ytman-row-buttons' }, [subscribe, dismiss]),
        ]),
      ]);
    }

    async function subscribeOne(row: RecommendationRow, button: HTMLButtonElement) {
      if (host.scan.snapshot().status === 'running') {
        host.notify('Pause the scan before subscribing.');
        return;
      }
      button.disabled = true;
      button.textContent = 'Subscribing…';
      try {
        await host.session.subscribe(row.channelId);
        await host.scan.noteSubscribed(row.channelId, row.channelName, row.avatarUrl);
        selected.delete(row.channelId);
        host.notify(`Subscribed to ${row.channelName}`);
        render();
      } catch (error) {
        host.notify(error instanceof Error ? error.message : 'Could not subscribe');
        render();
      }
    }

    async function subscribeSelected(data: RecommendationRow[]) {
      if (host.scan.snapshot().status === 'running') {
        host.notify('Pause the scan before subscribing.');
        return;
      }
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
      render();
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
