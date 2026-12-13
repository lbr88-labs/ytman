import { sanitizeSettings } from '../core/settings';
import type { YtmanSettings, YouTubeSession } from '../core/types';
import type { YtmanRepository } from '../core/storage/repository';
import type { KeyValueDriver } from '../core/storage/memory';
import { YtmanRepository as Repo } from '../core/storage/repository';
import { tools } from '../features/tools';
import { YTMAN_VERSION } from '../version';
import type { ToolHost, YtmanTool } from './host';
import { ScanService } from './scan-service';
import { UserMarks } from './user-marks';
import { downloadFile } from '../ui/download';
import { confirmDialog, openProgress } from '../ui/modal';
import { ensureStyles } from '../ui/styles';
import { mountSimpleDashboard } from '../ui/simple-dashboard';
import { el } from '../ui/dom';

export interface StartOptions {
  session: YouTubeSession;
  storage: KeyValueDriver;
  mode: 'overlay' | 'page';
  root?: HTMLElement;
  registerMenuCommand?: (label: string, onClick: () => void) => void;
  showLauncher?: boolean;
}

export async function startYtman(options: StartOptions): Promise<void> {
  ensureStyles();
  const repo = new Repo(options.storage);
  const settings = sanitizeSettings(await repo.getSettings());
  const marks = new UserMarks(repo);
  await marks.hydrate();
  const state = { settings };
  const scan = new ScanService({
    session: options.session,
    repo,
    getSettings: () => state.settings,
  });
  await scan.hydrate();

  const overlayParent = options.mode === 'page' ? options.root ?? document.body : null;
  const shell = createShell({
    mode: options.mode,
    parent: overlayParent,
    session: options.session,
    repo,
    scan,
    marks,
    getSettings: () => state.settings,
    setSettings: (next) => {
      state.settings = next;
      void repo.saveSettings(next);
    },
  });

  if (options.showLauncher !== false && options.mode === 'overlay') {
    const launcher = mountLauncher(shell.open, scan);
    options.registerMenuCommand?.('Open ytman', shell.open);
    shell.onCloseExtra = () => {
      launcher.hidden = false;
    };
  } else if (options.mode === 'page') {
    shell.open();
  }

  void options.session
    .info()
    .then((info) => {
      if (!info.loggedIn) shell.setBanner('Sign in to YouTube in this browser, then reopen ytman.');
    })
    .catch((error: unknown) => {
      shell.setBanner(error instanceof Error ? error.message : 'Could not reach your YouTube session.');
    });
}

function mountLauncher(open: () => void, scan: ScanService): HTMLButtonElement {
  const existing = document.getElementById('ytman-launcher');
  if (existing) existing.remove();
  const button = el('button', { id: 'ytman-launcher', type: 'button' }, ['ytman']);
  const mobile = location.hostname.startsWith('m.') || window.matchMedia('(max-width: 800px)').matches;
  if (mobile) button.classList.add('is-mobile');
  button.addEventListener('click', open);
  const paint = () => {
    const snap = scan.snapshot();
    if (snap.status === 'running' || snap.status === 'paused') {
      if (snap.phase === 'uploads' && snap.progress.uploadsTotal) {
        button.textContent = `ytman ${snap.progress.uploadsDone}/${snap.progress.uploadsTotal}`;
      } else button.textContent = snap.status === 'paused' ? 'ytman paused' : `ytman ${snap.phase}`;
    } else button.textContent = 'ytman';
  };
  scan.subscribe(paint);
  document.documentElement.append(button);
  window.setInterval(() => {
    if (!document.getElementById('ytman-launcher')) document.documentElement.append(button);
  }, 3000);
  document.addEventListener('yt-navigate-finish', () => {
    if (!document.getElementById('ytman-launcher')) document.documentElement.append(button);
  });
  return button;
}

function createShell(input: {
  mode: 'overlay' | 'page';
  parent: HTMLElement | null;
  session: StartOptions['session'];
  repo: YtmanRepository;
  scan: ScanService;
  marks: UserMarks;
  getSettings: () => YtmanSettings;
  setSettings: (settings: YtmanSettings) => void;
}): { open: () => void; setBanner: (text: string) => void; onCloseExtra?: () => void } {
  let active: YtmanTool = tools[0];
  let cleanup = () => {};
  let opened = false;
  let previousOverflow = '';
  let keyBlocker: ((event: KeyboardEvent) => void) | null = null;
  const banner = el('div', { class: 'ytman-banner' });
  banner.hidden = true;

  const app = el('div', { class: 'ytman-app' });
  const toolHost = el('div', { id: 'ytman-tool' });
  const nav = el('nav', { class: 'ytman-nav', role: 'tablist' });
  const modeToggle = el('div', { class: 'ytman-mode', role: 'group', 'aria-label': 'Display mode' });
  const close = el('button', { id: 'ytman-close', type: 'button', class: 'ytman-btn', 'aria-label': 'Close ytman' }, ['Close']);
  const headerActions = el('div', { class: 'ytman-header-actions' }, [
    modeToggle,
    input.mode === 'overlay' ? close : el('span', { class: 'ytman-muted' }, ['Signed-in session']),
  ]);
  app.append(
    el('header', { class: 'ytman-header' }, [
      el('div', { class: 'ytman-brand' }, ['ytman', el('span', {}, [`YouTube Manager ${YTMAN_VERSION}`])]),
      headerActions,
    ]),
    banner,
    nav,
    toolHost,
  );

  const layer =
    input.mode === 'overlay'
      ? el('div', { id: 'ytman-overlay' })
      : input.parent ?? document.body;
  if (input.mode === 'page') layer.classList.add('ytman-page');
  if (input.mode === 'overlay') layer.append(app);
  else layer.append(app);

  let bulkRunning = false;
  const hostBase = {
    mode: input.mode,
    session: input.session,
    repo: input.repo,
    scan: input.scan,
    marks: input.marks,
    getSettings: input.getSettings,
    updateSettings(patch: Partial<YtmanSettings>) {
      const previous = input.getSettings().uiMode;
      input.setSettings(sanitizeSettings({ ...input.getSettings(), ...patch }));
      if (input.getSettings().uiMode !== previous) {
        paintMode();
        mountActive();
      } else toolHost.dispatchEvent(new Event('ytman-render'));
    },
    confirm: (options: Parameters<ToolHost['confirm']>[0]) => confirmDialog(layer, options),
    notify(message: string, action?: { label: string; run: () => void }) {
      const toast = el('div', { class: 'ytman-toast', role: 'status' }, [message]);
      if (action) {
        const button = el('button', { type: 'button', class: 'ytman-btn' }, [action.label]);
        button.addEventListener('click', () => {
          action.run();
          toast.remove();
        });
        toast.append(button);
      }
      layer.append(toast);
      window.setTimeout(() => toast.remove(), action ? 6000 : 3200);
    },
    exportFile: downloadFile,
    progress: (title: string) => openProgress(layer, title),
    isBulkRunning: () => bulkRunning,
    setBulkRunning(running: boolean) {
      bulkRunning = running;
    },
  } satisfies ToolHost;

  function paintMode() {
    modeToggle.replaceChildren();
    for (const mode of ['simple', 'advanced'] as const) {
      const on = input.getSettings().uiMode === mode;
      const button = el('button', {
        type: 'button',
        class: on ? 'ytman-tab is-on' : 'ytman-tab',
        'aria-pressed': on ? 'true' : 'false',
      }, [mode === 'simple' ? 'Simple' : 'Advanced']);
      button.addEventListener('click', () => {
        if (input.getSettings().uiMode !== mode) hostBase.updateSettings({ uiMode: mode });
      });
      modeToggle.append(button);
    }
  }

  function paintNav() {
    nav.replaceChildren();
    for (const tool of tools) {
      const button = el('button', {
        type: 'button',
        class: tool.id === active.id ? 'ytman-tab is-on' : 'ytman-tab',
        role: 'tab',
        'aria-selected': tool.id === active.id ? 'true' : 'false',
      }, [tool.label]);
      button.addEventListener('click', () => activate(tool));
      nav.append(button);
    }
  }

  function mountActive() {
    cleanup();
    const simple = input.getSettings().uiMode !== 'advanced';
    nav.hidden = simple;
    if (simple) {
      cleanup = mountSimpleDashboard(toolHost, hostBase);
      return;
    }
    paintNav();
    cleanup = active.mount(toolHost, hostBase);
  }

  function activate(tool: YtmanTool) {
    active = tool;
    mountActive();
  }

  function open() {
    if (input.mode === 'overlay' && !layer.isConnected) document.documentElement.append(layer);
    const launcher = document.getElementById('ytman-launcher');
    if (launcher) launcher.hidden = true;
    if (!opened) {
      opened = true;
      paintMode();
      mountActive();
    }
    if (input.mode === 'overlay') {
      previousOverflow = document.documentElement.style.overflow;
      document.documentElement.style.overflow = 'hidden';
      keyBlocker = (event: KeyboardEvent) => {
        if (!layer.contains(event.target as Node)) return;
        if (event.key === 'Escape') closeShell();
        event.stopPropagation();
      };
      document.addEventListener('keydown', keyBlocker, true);
      close.focus();
    }
  }

  const shell: { open: () => void; setBanner: (text: string) => void; onCloseExtra?: () => void } = {
    open,
    setBanner(text: string) {
      banner.hidden = false;
      banner.textContent = text;
    },
  };

  function closeShell() {
    if (input.mode !== 'overlay') return;
    layer.remove();
    document.documentElement.style.overflow = previousOverflow;
    if (keyBlocker) document.removeEventListener('keydown', keyBlocker, true);
    opened = false;
    cleanup();
    cleanup = () => {};
    shell.onCloseExtra?.();
  }

  close.addEventListener('click', closeShell);
  return shell;
}
