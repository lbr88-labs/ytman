import { asYtcfg, createPageSession } from '../../core/youtube/session';
import type { YouTubeSession } from '../../core/types';
import type { SessionCall, SessionResult } from './protocol';

const pageWindow = window as Window & { ytcfg?: unknown; __ytmanBridge?: boolean };

if (!pageWindow.__ytmanBridge) {
  pageWindow.__ytmanBridge = true;
  let session: YouTubeSession | null = null;

  async function waitForYtcfg(timeoutMs = 20000): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (asYtcfg(pageWindow.ytcfg)?.get('INNERTUBE_API_KEY')) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  async function getSession(): Promise<YouTubeSession> {
    await waitForYtcfg();
    if (!session) {
      session = createPageSession({
        getYtcfg: () => asYtcfg(pageWindow.ytcfg),
        getCookie: () => document.cookie,
        origin: location.origin,
      });
    }
    return session;
  }

  async function dispatch(call: SessionCall): Promise<unknown> {
    const api = await getSession();
    switch (call.op) {
      case 'ping':
        return { ready: true };
      case 'info':
        return api.info();
      case 'subscriptions':
        return api.subscriptionPage(call.continuation);
      case 'uploads':
        return api.uploadsPage(call.channelId, call.continuation);
      case 'history':
        return api.historyPage(call.continuation);
      case 'subscribe':
        await api.subscribe(call.channelId, call.params);
        return { subscribed: call.channelId };
      case 'unsubscribe':
        await api.unsubscribe(call.channelId, call.params);
        return { unsubscribed: call.channelId };
      case 'channelTitle':
        return { name: (await api.channelTitle?.(call.channelId)) ?? null };
      default:
        throw new Error('Unknown ytman request');
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data as { source?: string; id?: string; call?: SessionCall } | null;
    if (!data || data.source !== 'ytman-bridge' || !data.id || !data.call) return;
    void dispatch(data.call)
      .then((result) => {
        const response: SessionResult = { ok: true, data: JSON.parse(JSON.stringify(result ?? null)) };
        window.postMessage({ source: 'ytman-bridge-result', id: data.id, response }, '*');
      })
      .catch((error: unknown) => {
        const response: SessionResult = { ok: false, error: error instanceof Error ? error.message : String(error) };
        window.postMessage({ source: 'ytman-bridge-result', id: data.id, response }, '*');
      });
  });
}
