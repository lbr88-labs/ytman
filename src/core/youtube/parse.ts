import type { HistoryEntry, HistoryPage, Json, ParsedChannel, SubscriptionPage, UploadsPage, VideoItem } from '../types';
import { parseHistoryHeader, parseRelativeLabel, parseRelativeTime } from '../time';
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

function textValue(value: Json | undefined): string {
  if (typeof value === 'string') return value.trim();
  return readText(value).trim();
}

function dateCandidates(obj: { [key: string]: Json }): string[] {
  const values = [
    textValue(obj.content),
    textValue(obj.simpleText),
    textValue(obj.text),
    textValue(obj.accessibilityLabel),
    textValue(obj.accessibilityText),
    textValue(dig(obj, 'accessibility', 'accessibilityData', 'label')),
  ];
  return values.filter((value, index) => value.length > 0 && value.length <= 80 && values.indexOf(value) === index);
}

/**
 * Channel grids currently send abbreviated copy ("4d ago", "1mo ago", "13y ago")
 * in `text.content`, and the full phrase ("4 days ago") only in `accessibilityLabel`.
 * Prefer the expanded phrase when both are present.
 */
function findPublishedText(node: Json | undefined, now: number): string {
  let best = '';
  let bestScore = -1;
  walk(node, (obj) => {
    for (const candidate of dateCandidates(obj)) {
      const relative = parseRelativeLabel(candidate, now);
      if (relative) {
        const score = (relative.abbreviated ? 1 : 3) + (candidate.toLowerCase() === relative.display.toLowerCase() ? 1 : 0);
        if (score > bestScore) {
          bestScore = score;
          best = relative.display;
        }
        continue;
      }
      if (bestScore < 0 && /^(today|yesterday)$/i.test(candidate) && parseHistoryHeader(candidate, now) != null) {
        best = candidate;
      }
    }
    return false;
  });
  return best;
}

function looksLikeChannelName(text: string, title: string): boolean {
  const value = text.trim();
  if (!value || value.length > 80 || value === title) return false;
  if (parseRelativeLabel(value, 0)) return false;
  if (/\bviews?\b|\bwatching\b|\bsubscribers?\b/i.test(value)) return false;
  if (/^[\d.,]+[KMB]?$/i.test(value)) return false;
  return true;
}

function labelCandidates(obj: { [key: string]: Json }): string[] {
  return [
    textValue(obj.accessibilityLabel),
    textValue(obj.accessibilityText),
    textValue(dig(obj, 'accessibilityContext', 'label')),
    textValue(dig(obj, 'rendererContext', 'accessibilityContext', 'label')),
    textValue(obj.text),
    textValue(dig(obj, 'title', 'content')),
    textValue(obj.title),
  ].filter((value, index, all) => value && all.indexOf(value) === index);
}

/**
 * History lockups often put the channel title on the avatar accessibility label
 * (or a metadata part) next to the browse id, not in ownerText.
 */
function extractChannelRef(node: Json | undefined, title: string): { channelId?: string; channelName?: string; avatarUrl?: string } {
  let channelId: string | undefined;
  let channelName: string | undefined;
  let avatarUrl: string | undefined;
  walk(node, (obj) => {
    const id = findBrowseId(obj);
    if (!id) return false;
    if (!channelId) channelId = id;
    if (!channelName) {
      for (const label of labelCandidates(obj)) {
        if (looksLikeChannelName(label, title)) {
          channelName = label;
          break;
        }
      }
    }
    if (!avatarUrl) {
      avatarUrl =
        bestThumbnail(dig(obj, 'avatar', 'avatarViewModel', 'image')) ??
        bestThumbnail(dig(obj, 'avatarViewModel', 'image')) ??
        bestThumbnail(dig(obj, 'avatar', 'image')) ??
        bestThumbnail(obj.avatar) ??
        bestThumbnail(obj.image);
    }
    return false;
  });
  return { channelId, channelName, avatarUrl };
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
  const title = readText(renderer.title) || 'Untitled';
  const publishedText = findPublishedText(renderer, now);
  const bylineName = readText(renderer.ownerText) || readText(renderer.shortBylineText) || readText(renderer.longBylineText);
  const bylineId =
    findBrowseId(renderer.ownerText) ?? findBrowseId(renderer.shortBylineText) ?? findBrowseId(renderer.longBylineText);
  const linked = !bylineName || !bylineId ? extractChannelRef(renderer, title) : {};
  return {
    videoId,
    title,
    publishedText,
    publishedAt: parseRelativeTime(publishedText, now),
    thumbnailUrl: bestThumbnail(renderer.thumbnail) ?? `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
    percentWatched: findProgress(renderer),
    channelId: bylineId ?? linked.channelId,
    channelName: bylineName || linked.channelName,
    channelAvatarUrl:
      bestThumbnail(renderer.channelThumbnailSupportedRenderers) ??
      bestThumbnail(renderer.channelThumbnail) ??
      linked.avatarUrl,
  };
}

function videoFromLockup(lockup: { [key: string]: Json }, now: number): ParsedVideo | null {
  if (typeof lockup.contentType === 'string' && lockup.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO') return null;
  const contentId = typeof lockup.contentId === 'string' ? lockup.contentId : '';
  const videoId = isVideoId(contentId) ? contentId : findWatchId(lockup) ?? '';
  if (!isVideoId(videoId)) return null;
  const title = readText(dig(lockup, 'metadata', 'lockupMetadataViewModel', 'title')) || readText(lockup.title) || 'Untitled';
  const publishedText = findPublishedText(lockup, now);
  const channel = extractChannelRef(lockup, title);
  const image = dig(lockup, 'contentImage', 'thumbnailViewModel', 'image');
  return {
    videoId,
    title,
    publishedText,
    publishedAt: parseRelativeTime(publishedText, now),
    thumbnailUrl: bestThumbnail(image) ?? `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
    percentWatched: findProgress(lockup),
    channelId: channel.channelId,
    channelName: channel.channelName,
    channelAvatarUrl: channel.avatarUrl,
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
