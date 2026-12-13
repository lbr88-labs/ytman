import { YTMAN_VERSION } from '../version';

export const YTMAN_CSS = `
#ytman-launcher {
  position: fixed;
  right: 16px;
  z-index: 2147483646;
  bottom: 24px;
  min-height: 44px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid #3ddc97;
  background: #10221c;
  color: #f3f6f4;
  font: 700 14px/1 system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
  cursor: pointer;
  box-shadow: 0 8px 24px rgba(0,0,0,.35);
  touch-action: manipulation;
}
#ytman-launcher.is-mobile { bottom: 76px; }
#ytman-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147483646;
  background: #0f1210;
  color: #f3f6f4;
  display: flex;
  max-width: 100vw;
  overflow: hidden;
  overflow-x: hidden;
}
.ytman-page {
  min-height: 100vh;
  min-height: 100dvh;
  background: #0f1210;
  color: #f3f6f4;
}
.ytman-app, .ytman-app * { box-sizing: border-box; }
.ytman-app {
  --bg: #0f1210;
  --surface: #171c19;
  --surface-2: #222a26;
  --line: #314038;
  --text: #f3f6f4;
  --muted: #a8b5ae;
  --accent: #3ddc97;
  --accent-ink: #06281a;
  --danger: #ff6b6b;
  --watched: #9dc1ff;
  --would: #f5c451;
  --skip: #ff8b7b;
  --unknown: #8aa099;
  width: 100%;
  max-width: min(960px, 100%);
  margin: 0 auto;
  height: 100vh;
  height: 100dvh;
  display: flex;
  flex-direction: column;
  color-scheme: dark;
  font: 16px/1.4 system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
  padding: env(safe-area-inset-top) env(safe-area-inset-right) 0 env(safe-area-inset-left);
  overflow: hidden;
  overflow-x: hidden;
}
.ytman-app h2, .ytman-app h3, .ytman-app p { margin: 0; }
.ytman-header, .ytman-nav { display: flex; align-items: center; gap: 8px; padding: 10px 12px; }
.ytman-header { justify-content: space-between; flex-wrap: wrap; border-bottom: 1px solid var(--line); max-width: 100%; }
.ytman-brand { display: flex; flex-direction: column; min-width: 0; flex: 1 1 140px; font-weight: 800; letter-spacing: -0.03em; }
.ytman-brand span { font-weight: 500; color: var(--muted); margin-left: 0; font-size: 12px; line-height: 1.3; overflow-wrap: anywhere; }
.ytman-header-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; max-width: 100%; }
.ytman-mode { display: flex; flex-wrap: wrap; gap: 4px; }
.ytman-mode .ytman-tab { white-space: nowrap; padding: 0 10px; }
.ytman-nav { gap: 8px; overflow: auto; border-bottom: 1px solid var(--line); max-width: 100%; }
.ytman-nav[hidden], .ytman-actions[hidden] { display: none; }
.ytman-tab, .ytman-btn, .ytman-chip, .ytman-keep, .ytman-expand {
  min-height: 44px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text);
  padding: 0 14px;
  font: inherit;
  cursor: pointer;
  touch-action: manipulation;
}
.ytman-tab.is-on, .ytman-chip.is-on, .ytman-keep[aria-pressed="true"], .ytman-would[aria-pressed="true"] {
  background: var(--accent);
  color: var(--accent-ink);
  border-color: transparent;
  font-weight: 700;
}
.ytman-btn-primary { background: var(--accent); color: var(--accent-ink); border-color: transparent; font-weight: 700; }
.ytman-btn-danger { background: #3a1616; color: #ffd7d7; border-color: #6b2b2b; font-weight: 700; }
.ytman-btn:disabled, .ytman-chip:disabled { opacity: .45; cursor: not-allowed; }
.ytman-banner { margin: 8px 12px 0; padding: 10px 12px; border-radius: 12px; background: #3a3014; color: #ffe7a3; }
#ytman-tool { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.ytman-tool { display: flex; flex-direction: column; min-height: 0; flex: 1; }
.ytman-scan, .ytman-details, .ytman-note, .ytman-list-head, .ytman-block { padding: 8px 12px; }
.ytman-note, .ytman-muted, .ytman-meta { color: var(--muted); }
.ytman-note { font-size: 14px; }
.ytman-scan-status { font-weight: 650; }
.ytman-controls { display: flex; flex-wrap: wrap; gap: 10px 12px; }
.ytman-field { display: flex; flex-direction: column; gap: 4px; flex: 1 1 140px; min-width: min(100%, 140px); font-size: 13px; color: var(--muted); }
.ytman-field-wide { flex-basis: 100%; }
.ytman-field input, .ytman-field select, .ytman-app input[type="number"], .ytman-app input[type="search"] {
  width: 100%;
  min-height: 44px;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--text);
  padding: 0 10px;
  font: inherit;
}
.ytman-field input[type="range"] { padding: 0; background: transparent; border: 0; width: 100%; max-width: 100%; min-width: 0; }
.ytman-scan-compact { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; max-width: 100%; }
.ytman-scan-compact .ytman-scan-status { flex: 1 1 160px; min-width: 0; overflow-wrap: anywhere; }
.ytman-scan-compact .ytman-btn { flex: 0 0 auto; }
.ytman-sliders { display: flex; flex-direction: column; gap: 10px; padding: 4px 12px 8px; max-width: 100%; min-width: 0; }
.ytman-sliders label { display: flex; flex-direction: column; gap: 2px; min-width: 0; max-width: 100%; color: var(--muted); font-size: 13px; }
.ytman-sliders strong { color: var(--text); font-size: 15px; font-weight: 700; overflow-wrap: anywhere; }
.ytman-sliders input[type="range"] { width: 100%; max-width: 100%; min-width: 0; min-height: 44px; margin: 0; accent-color: var(--accent); }
.ytman-live { color: var(--text); font-size: 16px; font-weight: 800; margin: 2px 0 0; overflow-wrap: anywhere; }
.ytman-sections { display: flex; flex-wrap: wrap; gap: 8px; padding: 0 12px 8px; max-width: 100%; }
.ytman-sections .ytman-tab { flex: 1 1 140px; max-width: 100%; white-space: normal; text-align: center; line-height: 1.2; min-height: 44px; padding: 8px 10px; }
.ytman-simple, .ytman-tool, #ytman-tool { min-width: 0; max-width: 100%; }
.ytman-chips { display: flex; flex-wrap: wrap; gap: 8px; }
.ytman-list-head, .ytman-row-actions, .ytman-actions, .ytman-modal-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.ytman-list-head p { flex: 1; }
.ytman-list { flex: 1; overflow: auto; min-height: 0; min-width: 0; padding: 0 12px 12px; }
.ytman-actions {
  position: sticky;
  bottom: 0;
  padding: 10px 12px calc(10px + env(safe-area-inset-bottom));
  background: color-mix(in srgb, var(--bg) 92%, transparent);
  border-top: 1px solid var(--line);
}
.ytman-actions .ytman-btn { flex: 1 1 160px; }
.ytman-row {
  content-visibility: auto;
  contain-intrinsic-size: auto 108px;
  border: 1px solid var(--line);
  background: var(--surface);
  border-radius: 16px;
  margin-bottom: 10px;
  overflow: hidden;
  min-width: 0;
}
.ytman-row.is-suggested { box-shadow: inset 3px 0 0 var(--skip); }
.ytman-row.is-kept { box-shadow: inset 3px 0 0 var(--accent); }
.ytman-row-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px; min-width: 0; }
.ytman-identity { display: flex; align-items: center; gap: 8px; flex: 1 1 auto; min-width: 0; }
.ytman-row-buttons { flex: 1 1 100%; display: flex; flex-wrap: wrap; gap: 8px; min-width: 0; }
.ytman-row-buttons .ytman-btn, .ytman-row-buttons .ytman-keep, .ytman-row-buttons .ytman-expand { flex: 1 1 140px; }
.ytman-check { display: grid; place-items: center; width: 44px; height: 44px; flex: 0 0 auto; }
.ytman-check input { width: 22px; height: 22px; }
.ytman-avatar-wrap, .ytman-thumb-wrap { display: grid; }
.ytman-identity > .ytman-avatar-wrap { flex: 0 0 auto; }
.ytman-avatar, .ytman-avatar-fallback {
  width: 40px; height: 40px; border-radius: 50%; object-fit: cover; background: var(--surface-2);
  display: grid; place-items: center; font-weight: 700;
}
.ytman-row-text { flex: 1; min-width: 0; }
.ytman-name-line { display: flex; justify-content: space-between; gap: 8px; align-items: baseline; min-width: 0; }
.ytman-name { flex: 1; min-width: 0; color: var(--text); font-weight: 700; text-decoration: none; overflow-wrap: break-word; }
.ytman-name:hover { text-decoration: underline; }
.ytman-pct { font-variant-numeric: tabular-nums; font-weight: 800; }
.ytman-breakdown, .ytman-video-title, .ytman-meta { min-width: 0; overflow-wrap: break-word; }
.ytman-videos { display: flex; flex-direction: column; gap: 10px; padding: 0 12px 12px; }
.ytman-video { display: flex; gap: 10px; align-items: flex-start; }
.ytman-thumb, .ytman-thumb-fallback {
  width: 120px; height: 68px; border-radius: 8px; object-fit: cover; background: #000; display: grid; place-items: center;
}
.ytman-video-body { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 6px; }
.ytman-video-title { font-weight: 650; }
.ytman-video-meta { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; color: var(--muted); font-size: 13px; }
.ytman-badge { display: inline-flex; align-items: center; min-height: 28px; padding: 0 8px; border-radius: 999px; font-size: 12px; font-weight: 700; }
.ytman-badge-watched { background: #1c2c4a; color: var(--watched); }
.ytman-badge-would_watch { background: #3a3014; color: var(--would); }
.ytman-badge-skipped { background: #3a1c1c; color: var(--skip); }
.ytman-badge-unknown { background: #24302b; color: var(--unknown); }
.ytman-would { align-self: flex-start; }
.ytman-empty { padding: 24px 8px; }
.ytman-empty h3 { margin-bottom: 6px; }
.ytman-backdrop { position: fixed; inset: 0; z-index: 2147483647; background: rgba(0,0,0,.62); display: grid; place-items: center; padding: 12px; }
.ytman-modal {
  width: min(560px, 100%);
  max-height: min(100%, 100dvh);
  overflow: auto;
  background: var(--surface);
  color: var(--text);
  border-radius: 16px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ytman-modal-list, .ytman-log { max-height: 40vh; overflow: auto; margin: 0; padding-left: 18px; }
.ytman-log .ok { color: var(--accent); }
.ytman-log .bad { color: var(--danger); }
.ytman-toast {
  position: fixed; left: 12px; right: 12px; bottom: calc(16px + env(safe-area-inset-bottom));
  z-index: 2147483647; display: flex; gap: 8px; justify-content: space-between; align-items: center;
  background: var(--surface-2); border: 1px solid var(--line); border-radius: 12px; padding: 10px 12px;
}
.ytman-app :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
@media (max-width: 420px) {
  .ytman-video { flex-direction: column; }
  .ytman-thumb, .ytman-thumb-fallback { width: 100%; height: auto; aspect-ratio: 16 / 9; }
}
@media (max-width: 799px) {
  .ytman-row-head { display: flex; flex-wrap: wrap; }
  .ytman-identity { flex: 1 1 auto; min-width: 0; }
  .ytman-row-text { flex: 1; min-width: 0; }
  .ytman-row-buttons { flex: 1 1 100%; }
  .ytman-name, .ytman-breakdown, .ytman-meta { min-width: 0; }
}
@media (min-width: 800px) {
  .ytman-row-buttons { flex: 0 0 auto; flex-wrap: nowrap; }
}
@media (prefers-reduced-motion: reduce) {
  .ytman-app * { scroll-behavior: auto; }
}
`;

export function ensureStyles(): void {
  if (document.getElementById('ytman-styles')) return;
  const style = document.createElement('style');
  style.id = 'ytman-styles';
  style.textContent = `/* ytman ${YTMAN_VERSION} */\n${YTMAN_CSS}`;
  document.documentElement.append(style);
}
