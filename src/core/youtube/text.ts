import type { Json } from '../types';

export function dig(node: Json | undefined, ...path: string[]): Json | undefined {
  let current: Json | undefined = node;
  for (const key of path) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return undefined;
    current = current[key];
  }
  return current;
}

export function readText(node: Json | undefined): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || typeof node !== 'object' || Array.isArray(node)) return '';
  if (typeof node.simpleText === 'string') return node.simpleText;
  if (typeof node.content === 'string') return node.content;
  if (Array.isArray(node.runs)) {
    return node.runs
      .map((run) => (run && typeof run === 'object' && !Array.isArray(run) && typeof run.text === 'string' ? run.text : ''))
      .join('');
  }
  const label = dig(node, 'accessibility', 'accessibilityData', 'label');
  return typeof label === 'string' ? label : '';
}

export function normalizeUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  if (url.startsWith('//')) return `https:${url}`;
  return url;
}

export function isVideoId(value: string): boolean {
  return /^[A-Za-z0-9_-]{11}$/.test(value);
}

export function isChannelId(value: string): boolean {
  return /^UC[\w-]{22}$/.test(value);
}

/** Pre-order walk. Return true from visit to skip the node's children. */
export function walk(node: Json | undefined, visit: (obj: { [key: string]: Json }) => boolean): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit);
    return;
  }
  if (visit(node)) return;
  for (const value of Object.values(node)) walk(value, visit);
}

export function bestThumbnail(node: Json | undefined, targetWidth = 120): string | undefined {
  if (!node || typeof node !== 'object') return undefined;
  const list = Array.isArray(node)
    ? node
    : Array.isArray(node.thumbnails)
      ? node.thumbnails
      : Array.isArray(node.sources)
        ? node.sources
        : undefined;
  if (!list) return undefined;
  const thumbs = list.flatMap((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.url !== 'string') return [];
    return [{ url: item.url, width: typeof item.width === 'number' ? item.width : undefined }];
  });
  if (!thumbs.length) return undefined;
  const sized = thumbs.filter((thumb) => thumb.width != null);
  const pick = sized.find((thumb) => (thumb.width as number) >= targetWidth) ?? sized[sized.length - 1] ?? thumbs[thumbs.length - 1];
  return normalizeUrl(pick.url);
}
