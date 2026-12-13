import { el } from './dom';
import type { ConfirmOptions, ProgressDialog } from '../app/host';

export function confirmDialog(parent: HTMLElement, options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const backdrop = el('div', { class: 'ytman-backdrop' });
    const dialog = el('div', { class: 'ytman-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': options.title });
    const items = options.items ?? [];
    const list = el('ul', { class: 'ytman-modal-list' });
    for (const item of items) list.append(el('li', {}, [item]));
    const cancel = el('button', { type: 'button', class: 'ytman-btn' }, ['Cancel']);
    const confirm = el('button', { type: 'button', class: options.danger ? 'ytman-btn ytman-btn-danger' : 'ytman-btn ytman-btn-primary' }, [
      options.confirmLabel,
    ]);
    let settled = false;
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      backdrop.remove();
      resolve(value);
    };
    cancel.addEventListener('click', () => finish(false));
    confirm.addEventListener('click', () => finish(true));
    dialog.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') finish(false);
    });
    dialog.append(
      el('h2', {}, [options.title]),
      el('p', {}, [options.description]),
      list,
      el('div', { class: 'ytman-modal-actions' }, [cancel, confirm]),
    );
    backdrop.append(dialog);
    parent.append(backdrop);
    cancel.focus();
  });
}

export function openProgress(parent: HTMLElement, title: string): ProgressDialog {
  const backdrop = el('div', { class: 'ytman-backdrop' });
  const dialog = el('div', { class: 'ytman-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
  const status = el('p', { class: 'ytman-progress-status' }, ['Starting…']);
  const log = el('ol', { class: 'ytman-log' });
  const stop = el('button', { type: 'button', class: 'ytman-btn ytman-btn-danger' }, ['Stop']);
  const actions = el('div', { class: 'ytman-modal-actions' }, [stop]);
  let stopCallback = () => {};
  stop.addEventListener('click', () => {
    if (stop.textContent === 'Close') {
      backdrop.remove();
      return;
    }
    stop.disabled = true;
    stop.textContent = 'Stopping…';
    stopCallback();
  });
  dialog.append(el('h2', {}, [title]), status, log, actions);
  backdrop.append(dialog);
  parent.append(backdrop);
  return {
    setStatus(text: string) {
      status.textContent = text;
    },
    log(line: string, ok: boolean) {
      const item = el('li', { class: ok ? 'ok' : 'bad' }, [line]);
      log.append(item);
      while (log.childElementCount > 80) log.firstElementChild?.remove();
      log.scrollTop = log.scrollHeight;
    },
    finish() {
      stop.disabled = false;
      stop.textContent = 'Close';
      stop.className = 'ytman-btn';
    },
    addAction(label: string, onClick: () => void) {
      const button = el('button', { type: 'button', class: 'ytman-btn' }, [label]);
      button.addEventListener('click', onClick);
      actions.prepend(button);
    },
    onStop(callback: () => void) {
      stopCallback = callback;
    },
  };
}
