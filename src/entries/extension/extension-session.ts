import './chrome';
import type { YouTubeSession } from '../../core/types';
import type { HistoryPage, SessionInfo, SubscriptionPage, UploadsPage } from '../../core/types';
import type { SessionCall, SessionResult } from './protocol';

async function call<T>(request: SessionCall): Promise<T> {
  const response = (await chrome.runtime.sendMessage({
    target: 'ytman-background',
    action: 'call',
    call: request,
  })) as SessionResult | undefined;
  if (!response?.ok) throw new Error(response?.error || 'Could not reach your signed-in YouTube tab.');
  return response.data as T;
}

export function createExtensionSession(): YouTubeSession {
  return {
    info: () => call<SessionInfo>({ op: 'info' }),
    subscriptionPage: (continuation) => call<SubscriptionPage>({ op: 'subscriptions', continuation }),
    uploadsPage: (channelId, continuation) => call<UploadsPage>({ op: 'uploads', channelId, continuation }),
    historyPage: (continuation) => call<HistoryPage>({ op: 'history', continuation }),
    async subscribe(channelId, params) {
      await call({ op: 'subscribe', channelId, params });
    },
    async unsubscribe(channelId, params) {
      await call({ op: 'unsubscribe', channelId, params });
    },
    async channelTitle(channelId) {
      const data = await call<{ name?: string | null }>({ op: 'channelTitle', channelId });
      return data?.name || undefined;
    },
  };
}
