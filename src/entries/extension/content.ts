import './chrome';
import { SESSION_OPS, type SessionCall, type SessionResult } from './protocol';

const flag = globalThis as { __ytmanContent?: boolean };
if (!flag.__ytmanContent) {
  flag.__ytmanContent = true;

  function forward(call: SessionCall): Promise<SessionResult> {
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        window.removeEventListener('message', onResult);
        resolve({ ok: false, error: 'The YouTube page took too long to answer. Reload the YouTube tab and try again.' });
      }, 45000);
      function onResult(event: MessageEvent) {
        if (event.source !== window) return;
        const data = event.data as { source?: string; id?: string; response?: SessionResult } | null;
        if (!data || data.source !== 'ytman-bridge-result' || data.id !== id) return;
        window.clearTimeout(timer);
        window.removeEventListener('message', onResult);
        resolve(data.response ?? { ok: false, error: 'Empty response from the YouTube page' });
      }
      window.addEventListener('message', onResult);
      window.postMessage({ source: 'ytman-bridge', id, call }, '*');
    });
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.target !== 'ytman-content' || !message.call || !SESSION_OPS.has(message.call.op as SessionCall['op'])) return;
    const call = message.call as SessionCall;
    if (call.op === 'ping') {
      sendResponse({ ok: true, data: { ready: true } } satisfies SessionResult);
      return;
    }
    void forward(call).then(sendResponse);
    return true;
  });
}
