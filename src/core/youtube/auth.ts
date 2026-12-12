export interface SidCookies {
  sapisid: string | null;
  secure1p: string | null;
  secure3p: string | null;
}

export function readCookie(cookieHeader: string, name: string): string | null {
  for (const part of cookieHeader.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    if (part.slice(0, index).trim() !== name) continue;
    const raw = part.slice(index + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

export function readSidCookies(cookieHeader: string): SidCookies {
  return {
    sapisid: readCookie(cookieHeader, 'SAPISID'),
    secure1p: readCookie(cookieHeader, '__Secure-1PAPISID'),
    secure3p: readCookie(cookieHeader, '__Secure-3PAPISID'),
  };
}

export function parseDataSyncId(dataSyncId: string | null | undefined): {
  delegatedSessionId: string | null;
  userSessionId: string | null;
} {
  if (!dataSyncId) return { delegatedSessionId: null, userSessionId: null };
  const index = dataSyncId.indexOf('||');
  if (index === -1) return { delegatedSessionId: null, userSessionId: dataSyncId || null };
  const first = dataSyncId.slice(0, index);
  const second = dataSyncId.slice(index + 2);
  if (second) return { delegatedSessionId: first || null, userSessionId: second };
  return { delegatedSessionId: null, userSessionId: first || null };
}

export function resolveUserSessionId(config: { USER_SESSION_ID?: string | null; DATASYNC_ID?: string | null }): string | null {
  if (config.USER_SESSION_ID) return config.USER_SESSION_ID;
  return parseDataSyncId(config.DATASYNC_ID).userSessionId;
}

export async function sha1Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Authorization header used by the YouTube web client.
 * When a user session id is available the hash is `session timestamp sid origin`
 * and each scheme is suffixed with `_u`.
 */
export async function buildAuthorizationHeader(input: {
  cookies: SidCookies;
  origin: string;
  userSessionId?: string | null;
  nowMs?: number;
}): Promise<string | null> {
  const timestamp = String(Math.floor((input.nowMs ?? Date.now()) / 1000));
  const sapisid = input.cookies.sapisid || input.cookies.secure3p;
  const schemes: [string, string | null][] = [
    ['SAPISIDHASH', sapisid],
    ['SAPISID1PHASH', input.cookies.secure1p],
    ['SAPISID3PHASH', input.cookies.secure3p],
  ];
  const parts: string[] = [];
  for (const [scheme, sid] of schemes) {
    if (!sid) continue;
    const material = input.userSessionId
      ? `${input.userSessionId} ${timestamp} ${sid} ${input.origin}`
      : `${timestamp} ${sid} ${input.origin}`;
    const hex = await sha1Hex(material);
    parts.push(input.userSessionId ? `${scheme} ${timestamp}_${hex}_u` : `${scheme} ${timestamp}_${hex}`);
  }
  return parts.length ? parts.join(' ') : null;
}
