import { asYtcfg, createPageSession } from '../core/youtube/session';
import { openStorage } from '../core/storage/open';
import { startYtman } from '../app/start';

declare global {
  var unsafeWindow: (Window & { ytcfg?: unknown; __ytmanLoaded?: boolean }) | undefined;
  interface Window {
    ytcfg?: unknown;
    __ytmanLoaded?: boolean;
  }
}

function pageWindow(): Window & { ytcfg?: unknown; __ytmanLoaded?: boolean } {
  if (typeof unsafeWindow !== 'undefined' && unsafeWindow) return unsafeWindow;
  return window;
}

function registerMenu(label: string, onClick: () => void): void {
  const scope = globalThis as {
    GM_registerMenuCommand?: (name: string, callback: () => void) => void;
    GM?: { registerMenuCommand?: (name: string, callback: () => void) => void };
  };
  try {
    if (typeof scope.GM_registerMenuCommand === 'function') {
      scope.GM_registerMenuCommand(label, onClick);
      return;
    }
    scope.GM?.registerMenuCommand?.(label, onClick);
  } catch {
    /* The on-page button still opens ytman when a manager has no menu API. */
  }
}

function main(): void {
  if (window.top !== window.self) return;
  document.addEventListener(
    'keydown',
    (event) => {
      const overlay = document.getElementById('ytman-overlay');
      if (!overlay?.contains(event.target as Node)) return;
      if (event.key === 'Escape') document.getElementById('ytman-close')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      event.stopPropagation();
    },
    true,
  );
  const page = pageWindow();
  if (page.__ytmanLoaded) return;
  page.__ytmanLoaded = true;

  void openStorage(page.indexedDB)
    .then((storage) =>
      startYtman({
        storage,
        mode: 'overlay',
        showLauncher: true,
        registerMenuCommand: registerMenu,
        session: createPageSession({
          getYtcfg: () => asYtcfg(page.ytcfg),
          getCookie: () => page.document.cookie,
          origin: page.location.origin,
        }),
      }),
    )
    .catch((error: unknown) => {
      console.error('ytman could not start', error);
      const note = document.createElement('div');
      note.textContent = `ytman could not start: ${error instanceof Error ? error.message : String(error)}`;
      note.style.cssText = 'position:fixed;right:12px;bottom:88px;z-index:2147483646;background:#3a1616;color:#fff;padding:10px 12px;border-radius:10px;max-width:280px';
      document.documentElement.append(note);
    });
}

main();
