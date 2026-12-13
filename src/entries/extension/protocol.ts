export type SessionCall =
  | { op: 'ping' }
  | { op: 'info' }
  | { op: 'subscriptions'; continuation?: string }
  | { op: 'uploads'; channelId: string; continuation?: string }
  | { op: 'history'; continuation?: string }
  | { op: 'subscribe'; channelId: string; params?: string }
  | { op: 'unsubscribe'; channelId: string; params?: string }
  | { op: 'channelTitle'; channelId: string };

export interface SessionResult {
  ok: boolean;
  data?: unknown;
  error?: string;
}

export const SESSION_OPS = new Set<SessionCall['op']>([
  'ping',
  'info',
  'subscriptions',
  'uploads',
  'history',
  'subscribe',
  'unsubscribe',
  'channelTitle',
]);
