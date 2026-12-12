import type { HistoryEntry, HistoryPage, Json, ParsedChannel, SubscriptionPage, UploadsPage, VideoItem } from '../types';
import { parseHistoryHeader, parseRelativeTime } from '../time';
import { bestThumbnail, dig, isChannelId, isVideoId, readText, walk } from './text';

export const VIDEOS_TAB_PARAMS = 'EgZ2aWRlb3PyBgQKAjoA';
export const SUBSCRIPTIONS_BROWSE_ID = 'FEchannels';
export const HISTORY_BROWSE_ID = 'FEhistory';
/** Default subscribe params used by the web client when a channel-specific value is absent. */
export const DEFAULT_SUBSCRIBE_PARAMS = 'EgIIARgAUAE=';

const HISTORY_PAUSED_RE = /watch history is (off|paused)|history is paused|watch history isn.?t available|manage your watch history/i;

interface ParsedVideo extends VideoItem {}

function readContinuation(obj: { [key: string]: Json }): string | undefined {
  const token = dig(obj, 'continuationItemRenderer', 'continuationEndpoint', 'continuationCommand', 'token');
  if (typeof token === 'string' && token) return token;
  const legacy = dig(obj, 'nextContinuationData', 'continuation');
  if (typeof legacy === 'string' && legacy) return legacy;
  return undefined;
}

function findBrowseId(node: Json | undefined): string | undefined {
  let found: string | undefined;
  walk(node, (obj) => {
    const endpoint = obj.browseEndpoint;
    if (endpoint && typeof endpoint === 'object' && !Array.isArray(endpoint)) {
      const id = endpoint.browseId;
      if (typeof id === 'string' && isChannelId(id)) found = id;
    }
    return false;
  });
  return found;
}

function findEndpointParams(node: Json | undefined, key: string): string | undefined {
  let params: string | undefined;
  walk(node, (obj) => {
    const endpoint = obj[key];
    if (endpoint && typeof endpoint === 'object' && !Array.isArray(endpoint) && typeof endpoint.params === 'string') {
      params = endpoint.params;
    }
    return false;
  });
  return params;
}

function findProgress(node: Json | undefined): number | null {
  let found: number | null = null;
  walk(node, (obj) => {
    for (const key of ['percentDurationWatched', 'startPercent', 'percentWatched']) {
      const value = obj[key];
      if (typeof value === 'number' && value > 0 && value <= 100) found = value;
    }
    return false;
  });
  return found;
}

function findPublishedText(node: Json | undefined, now: number): string {
  let best = '';
  walk(node, (obj) => {
    const candidates = [obj.content, obj.simpleText, readText(obj)];
    for (const candidate of candidates) {
      if (typeof candidate !== 'string') continue;
      const text = candidate.trim();
      if (!text || text.length > 80) continue;
      if (parseRelativeTime(text, now) == null && parseHistoryHeader(text, now) == null) continue;
      if (!best || text.length < best.length) best = text;
    }
    return false;
  });
  return best;
}

function findWatchId(node: Json | undefined): string | undefined {
  let found: string | undefined;
  walk(node, (obj) => {
    const endpoint = obj.watchEndpoint;
    if (endpoint && typeof endpoint === 'object' && !Array.isArray(endpoint) && typeof endpoint.videoId === 'string' && isVideoId(endpoint.videoId)) {
      found = endpoint.videoId;
    }
    return false;
  });
  return found;
}

function videoFromRenderer(renderer: { [key: string]: Json }, now: number): ParsedVideo | null {
  const videoId = typeof renderer.videoId === 'string' ? renderer.videoId : '';
  if (!isVideoId(videoId)) return null;
  const publishedText = readText(renderer.publishedTimeText) || findPublishedText(renderer, now);
  const channelId = findBrowseId(renderer.ownerText) ?? findBrowseId(renderer.shortBylineText) ?? findBrowseId(renderer.longBylineText);
  return {
    videoId,
    title: readText(renderer.title) || 'Untitled',
    publishedText,
    publishedAt: parseRelativeTime(publishedText, now),
    thumbnailUrl: bestThumbnail(renderer.thumbnail) ?? `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
    percentWatched: findProgress(renderer),
    channelId,
    channelName: readText(renderer.ownerText) || readText(renderer.shortBylineText) || readText(renderer.longBylineText) || undefined,
    channelAvatarUrl: bestThumbnail(renderer.channelThumbnailSupportedRenderers) ?? bestThumbnail(renderer.channelThumbnail),
  };
}

function videoFromLockup(lockup: { [key: string]: Json }, now: number): ParsedVideo | null {
  if (typeof lockup.contentType === 'string' && lockup.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO') return null;
  const contentId = typeof lockup.contentId === 'string' ? lockup.contentId : '';
  const videoId = isVideoId(contentId) ? contentId : findWatchId(lockup) ?? '';
  if (!isVideoId(videoId)) return null;
  const metadata = lockup.metadata;
  const publishedText = findPublishedText(metadata ?? lockup, now);
  const title = readText(dig(lockup, 'metadata', 'lockupMetadataViewModel', 'title')) || readText(lockup.title) || 'Untitled';
  const image = dig(lockup, 'contentImage', 'thumbnailViewModel', 'image');
  return {
    videoId,
    title,
    publishedText,
    publishedAt: parseRelativeTime(publishedText, now),
    thumbnailUrl: bestThumbnail(image) ?? `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
    percentWatched: findProgress(lockup),
    channelId: metadata ? findBrowseId(metadata) : undefined,
    channelName: undefined,
    channelAvatarUrl: undefined,
  };
}

export function extractVideo(node: Json | undefined, now: number): VideoItem | null {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return null;
  const renderer = node.videoRenderer ?? node.gridVideoRenderer ?? node.compactVideoRenderer ?? node.playlistVideoRenderer;
  if (renderer && typeof renderer === 'object' && !Array.isArray(renderer)) return videoFromRenderer(renderer, now);
  if (node.lockupViewModel && typeof node.lockupViewModel === 'object' && !Array.isArray(node.lockupViewModel)) {
    return videoFromLockup(node.lockupViewModel, now);
  }
  if (node.richItemRenderer && typeof node.richItemRenderer === 'object' && !Array.isArray(node.richItemRenderer)) {
    const content = node.richItemRenderer.content;
    return extractVideo(content, now);
  }
  if (typeof node.videoId === 'string') return videoFromRenderer(node, now);
  return null;
}

function channelFromRenderer(renderer: { [key: string]: Json }): ParsedChannel | null {
  const channelId = typeof renderer.channelId === 'string' ? renderer.channelId : '';
  if (!isChannelId(channelId)) return null;
  return {
    channelId,
    name: readText(renderer.title) || channelId,
    avatarUrl: bestThumbnail(renderer.thumbnail, 88),
    unsubscribeParams: findEndpointParams(renderer, 'unsubscribeEndpoint'),
    subscribeParams: findEndpointParams(renderer, 'subscribeEndpoint'),
  };
}

export function parseSubscriptionPage(root: Json): SubscriptionPage {
  const channels: ParsedChannel[] = [];
  const seen = new Set<string>();
  let continuation: string | undefined;
  walk(root, (obj) => {
    const renderer = obj.channelRenderer ?? obj.gridChannelRenderer;
    if (renderer && typeof renderer === 'object' && !Array.isArray(renderer)) {
      const channel = channelFromRenderer(renderer);
      if (channel && !seen.has(channel.channelId)) {
        seen.add(channel.channelId);
        channels.push(channel);
      }
      const token = readContinuation(obj);
      if (token) continuation = token;
      return true;
    }
    const token = readContinuation(obj);
    if (token) continuation = token;
    return false;
  });
  return { channels, continuation };
}

function sortNewestFirst(videos: VideoItem[]): VideoItem[] {
  return videos
    .map((video, index) => ({ video, index }))
    .sort((a, b) => {
      if (a.video.publishedAt != null && b.video.publishedAt != null && a.video.publishedAt !== b.video.publishedAt) {
        return b.video.publishedAt - a.video.publishedAt;
      }
      return a.index - b.index;
    })
    .map((item) => item.video);
}

export function parseUploadsPage(root: Json, now: number): UploadsPage {
  const videos: VideoItem[] = [];
  const seen = new Set<string>();
  let continuation: string | undefined;
  walk(root, (obj) => {
    const token = readContinuation(obj);
    if (token) continuation = token;
    const video = extractVideo(obj, now);
    if (!video) return false;
    if (!seen.has(video.videoId)) {
      seen.add(video.videoId);
      videos.push(video);
    }
    return true;
  });
  return { videos: sortNewestFirst(videos), continuation };
}

function historyEntryFromVideo(video: VideoItem, label: string, watchedAt: number | null): HistoryEntry {
  return {
    videoId: video.videoId,
    title: video.title,
    channelId: video.channelId,
    channelName: video.channelName,
    channelAvatarUrl: video.channelAvatarUrl,
    thumbnailUrl: video.thumbnailUrl,
    watchedAt,
    sectionLabel: label,
  };
}

export function parseHistoryPage(root: Json, now: number): HistoryPage {
  const entries: HistoryEntry[] = [];
  const seen = new Set<string>();
  let continuation: string | undefined;
  let carryLabel = '';

  const push = (video: VideoItem, label: string, watchedAt: number | null) => {
    if (seen.has(video.videoId)) return;
    seen.add(video.videoId);
    entries.push(historyEntryFromVideo(video, label, watchedAt));
  };

  let sawSection = false;
  walk(root, (obj) => {
    if (!obj.itemSectionRenderer || typeof obj.itemSectionRenderer !== 'object' || Array.isArray(obj.itemSectionRenderer)) {
      return false;
    }
    sawSection = true;
    const section = obj.itemSectionRenderer;
    const header = readText(dig(section, 'header', 'itemSectionHeaderRenderer', 'title')) || readText(section.header);
    const label = header || carryLabel;
    if (header) carryLabel = header;
    const watchedAt = parseHistoryHeader(label, now);
    const contents = Array.isArray(section.contents) ? section.contents : [];
    for (const item of contents) {
      const video = extractVideo(item, now);
      if (video) push(video, label, watchedAt);
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const token = readContinuation(item);
        if (token) continuation = token;
      }
    }
    return true;
  });

  walk(root, (obj) => {
    const token = readContinuation(obj);
    if (token) continuation = token;
    return false;
  });

  if (!sawSection) {
    walk(root, (obj) => {
      const video = extractVideo(obj, now);
      if (!video) return false;
      push(video, '', null);
      return true;
    });
  }

  const historyPaused = entries.length === 0 && HISTORY_PAUSED_RE.test(JSON.stringify(root));
  return { entries, continuation, historyPaused };
}
