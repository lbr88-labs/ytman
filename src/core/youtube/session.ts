import { withRetries } from '../net/retry';
import type { HistoryPage, Json, SessionInfo, SubscriptionPage, UploadsPage, YouTubeSession } from '../types';
import { buildAuthorizationHeader, parseDataSyncId, readSidCookies, resolveUserSessionId } from './auth';
import { YouTubeRequestError, isRetryableError } from './errors';
import { parseChannelHeaderName, parseRssChannelName } from './channel-name';
import {
  DEFAULT_SUBSCRIBE_PARAMS,
  HISTORY_BROWSE_ID,
  SUBSCRIPTIONS_BROWSE_ID,
  VIDEOS_TAB_PARAMS,
  parseHistoryPage,
  parseSubscriptionPage,
  parseUploadsPage,
} from './parse';

export interface YtcfgLike {
  get(key: string): unknown;
}

export interface PageEnv {
  getYtcfg: () => YtcfgLike | null;
  getCookie: () => string;
  origin: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function cloneContext(value: unknown): { client: Record<string, unknown> } {
  const fallback = { client: { clientName: 'WEB', clientVersion: '2.20260101.00.00', hl: 'en' } };
  try {
    const cloned = typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
    if (cloned && typeof cloned === 'object' && cloned.client && typeof cloned.client === 'object') {
      cloned.client.hl = 'en';
      return cloned as { client: Record<string, unknown> };
    }
  } catch {
    /* Use the fallback context when ytcfg cannot be cloned. */
  }
  return fallback;
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.ok) {
    let message = `YouTube request failed (${response.status})`;
    try {
      const body = (await response.json()) as { error?: { message?: string } };
      if (body?.error?.message) message = body.error.message;
    } catch {
      /* The body was not JSON. */
    }
    throw new YouTubeRequestError(message, response.status, response.status === 429 || response.status >= 500);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new YouTubeRequestError('YouTube returned a response that was not JSON.', 502, true);
  }
  if (body && typeof body === 'object') {
    const record = body as { error?: { code?: number; message?: string }; success?: boolean };
    if (record.error) {
      const code = Number(record.error.code) || response.status || 400;
      throw new YouTubeRequestError(record.error.message || 'YouTube API error', code, code === 429 || code >= 500);
    }
    if (record.success === false) throw new YouTubeRequestError('YouTube rejected the request.', 400, false);
  }
  return body;
}

export function createPageSession(env: PageEnv): YouTubeSession {
  const fetchImpl = env.fetchImpl ?? fetch;
  const now = env.now ?? Date.now;
  const sleep = env.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  async function post(endpoint: string, extra: Record<string, unknown>): Promise<unknown> {
    const attempt = async () => {
      const cfg = env.getYtcfg();
      if (!cfg) throw new YouTubeRequestError('YouTube config is not available. Reload the page while signed in.', 0, true);
      const context = cloneContext(cfg.get('INNERTUBE_CONTEXT'));
      const cookies = readSidCookies(env.getCookie());
      const userSessionId = resolveUserSessionId({
        USER_SESSION_ID: stringOrNull(cfg.get('USER_SESSION_ID')),
        DATASYNC_ID: stringOrNull(cfg.get('DATASYNC_ID')),
      });
      const authorization = await buildAuthorizationHeader({
        cookies,
        origin: env.origin,
        userSessionId,
        nowMs: now(),
      });
      if (!authorization) throw new YouTubeRequestError('Sign in to YouTube to use ytman.', 401, false);

      const headers: Record<string, string> = {
        'content-type': 'application/json',
        authorization,
        'x-origin': env.origin,
        'x-youtube-client-name': String(cfg.get('INNERTUBE_CONTEXT_CLIENT_NAME') ?? (env.origin.includes('m.youtube') ? 2 : 1)),
        'x-youtube-client-version': String(cfg.get('INNERTUBE_CLIENT_VERSION') ?? context.client.clientVersion ?? ''),
        'x-goog-authuser': String(cfg.get('SESSION_INDEX') ?? 0),
      };
      const delegated =
        stringOrNull(cfg.get('DELEGATED_SESSION_ID')) ?? parseDataSyncId(stringOrNull(cfg.get('DATASYNC_ID'))).delegatedSessionId;
      if (delegated) headers['x-goog-pageid'] = delegated;
      const visitor = stringOrNull(cfg.get('VISITOR_DATA'));
      if (visitor) headers['x-goog-visitor-id'] = visitor;
      if (cfg.get('LOGGED_IN') !== false) headers['x-youtube-bootstrap-logged-in'] = 'true';

      const url = new URL(`${env.origin}/youtubei/v1/${endpoint}`);
      url.searchParams.set('prettyPrint', 'false');
      const apiKey = stringOrNull(cfg.get('INNERTUBE_API_KEY'));
      if (apiKey) url.searchParams.set('key', apiKey);

      const response = await fetchImpl(url.toString(), {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({ context, ...extra }),
      });
      return readJson(response);
    };

    return withRetries(attempt, { attempts: 4, sleep, isRetryable: isRetryableError, baseDelayMs: 1000 });
  }

  return {
    async info(): Promise<SessionInfo> {
      const cfg = env.getYtcfg();
      const cookies = readSidCookies(env.getCookie());
      const loggedIn = Boolean(cookies.sapisid || cookies.secure3p) && cfg?.get('LOGGED_IN') !== false;
      return {
        loggedIn,
        origin: env.origin,
        clientName: String(cfg?.get('INNERTUBE_CLIENT_NAME') ?? ''),
        clientVersion: String(cfg?.get('INNERTUBE_CLIENT_VERSION') ?? ''),
      };
    },
    async subscriptionPage(continuation?: string): Promise<SubscriptionPage> {
      const body = continuation ? { continuation } : { browseId: SUBSCRIPTIONS_BROWSE_ID };
      return parseSubscriptionPage((await post('browse', body)) as never);
    },
    async uploadsPage(channelId: string, continuation?: string): Promise<UploadsPage> {
      const body = continuation ? { continuation } : { browseId: channelId, params: VIDEOS_TAB_PARAMS };
      return parseUploadsPage((await post('browse', body)) as never, now());
    },
    async historyPage(continuation?: string): Promise<HistoryPage> {
      const body = continuation ? { continuation } : { browseId: HISTORY_BROWSE_ID };
      return parseHistoryPage((await post('browse', body)) as never, now());
    },
    async subscribe(channelId: string, params?: string): Promise<void> {
      await post('subscription/subscribe', { channelIds: [channelId], params: params || DEFAULT_SUBSCRIBE_PARAMS });
    },
    async unsubscribe(channelId: string, params?: string): Promise<void> {
      const body: Record<string, unknown> = { channelIds: [channelId] };
      if (params) body.params = params;
      await post('subscription/unsubscribe', body);
    },
    async channelTitle(channelId: string): Promise<string | undefined> {
      try {
        const response = await fetchImpl(`${env.origin}/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`, {
          credentials: 'include',
        });
        if (response.ok) {
          const name = parseRssChannelName(await response.text());
          if (name) return name;
        }
      } catch {
        /* RSS is a convenience. The channel page is the fallback. */
      }
      try {
        const page = (await post('browse', { browseId: channelId })) as Json;
        return parseChannelHeaderName(page);
      } catch {
        return undefined;
      }
    },
  };
}

export function asYtcfg(value: unknown): YtcfgLike | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as { get?: (key: string) => unknown; data_?: Record<string, unknown> };
  if (typeof candidate.get === 'function') return { get: (key) => candidate.get!(key) };
  if (candidate.data_ && typeof candidate.data_ === 'object') return { get: (key) => candidate.data_?.[key] };
  return null;
}
