import type { HistoryEntry, Json } from '../types';
import { isChannelId, readText, walk } from './text';

export function missingChannelName(name: string | undefined, channelId: string): boolean {
  const value = name?.trim() ?? '';
  if (!value) return true;
  if (value === channelId) return true;
  return isChannelId(value);
}

export function usableChannelName(name: string | undefined, channelId: string): string | undefined {
  return missingChannelName(name, channelId) ? undefined : name?.trim();
}

export function decodeXml(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** Channel name from a YouTube uploads RSS feed (`<author><name>`). */
export function parseRssChannelName(xml: string): string | undefined {
  const author = xml.match(/<author>([\s\S]*?)<\/author>/i)?.[1];
  const raw = author?.match(/<name>([\s\S]*?)<\/name>/i)?.[1];
  if (!raw) return undefined;
  const name = decodeXml(raw).trim();
  return name || undefined;
}

/** Channel title from an InnerTube channel browse response. */
export function parseChannelHeaderName(root: Json): string | undefined {
  let found: string | undefined;
  walk(root, (obj) => {
    const metadata = obj.channelMetadataRenderer;
    if (metadata && typeof metadata === 'object' && !Array.isArray(metadata) && typeof metadata.title === 'string' && metadata.title.trim()) {
      found = metadata.title.trim();
      return true;
    }
    const header = obj.c4TabbedHeaderRenderer;
    if (header && typeof header === 'object' && !Array.isArray(header)) {
      const title = readText(header.title).trim();
      if (title) {
        found = title;
        return true;
      }
    }
    const page = obj.pageHeaderViewModel;
    if (page && typeof page === 'object' && !Array.isArray(page)) {
      const title = readText(page.title).trim() || textContent(page);
      if (title && !isChannelId(title)) {
        found = title;
        return true;
      }
    }
    return false;
  });
  return found;
}

function textContent(node: { [key: string]: Json }): string {
  const content = node.content;
  return typeof content === 'string' ? content.trim() : '';
}

export async function enrichHistoryNames(
  entries: readonly HistoryEntry[],
  lookup: (channelId: string) => Promise<string | undefined>,
): Promise<HistoryEntry[]> {
  const missing = new Set<string>();
  for (const entry of entries) {
    if (entry.channelId && missingChannelName(entry.channelName, entry.channelId)) missing.add(entry.channelId);
  }
  const resolved = new Map<string, string>();
  for (const channelId of missing) {
    try {
      const name = (await lookup(channelId))?.trim();
      if (name && !missingChannelName(name, channelId)) resolved.set(channelId, name);
    } catch {
      /* One channel lookup should not drop the rest. */
    }
  }
  if (!resolved.size) return [...entries];
  return entries.map((entry) => {
    const name = entry.channelId ? resolved.get(entry.channelId) : undefined;
    return name ? { ...entry, channelName: name } : entry;
  });
}
