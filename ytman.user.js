// ==UserScript==
// @name         ytman
// @namespace    ytman
// @version      0.2.2
// @description  YouTube Manager — subscription cleaner and subscribe recommendations in your signed-in YouTube session.
// @author       lbr88-labs
// @license      MIT
// @homepageURL  https://github.com/lbr88-labs/ytman
// @updateURL    https://raw.githubusercontent.com/lbr88-labs/ytman/main/ytman.user.js
// @downloadURL  https://raw.githubusercontent.com/lbr88-labs/ytman/main/ytman.user.js
// @match        https://www.youtube.com/*
// @match        https://m.youtube.com/*
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @run-at       document-idle
// @noframes
// ==/UserScript==
// Copyright (c) 2026 lbr88-labs. Released under the MIT License.
// Unminified bundle of the ytman TypeScript source.
// Shared layers: core/youtube (signed-in InnerTube session), core/storage,
// core/scoring, features/sub-cleaner, features/sub-recommendations, and the ui shell.
// Data stays in this browser. Requests go only to YouTube.

"use strict";
(() => {
  // src/core/net/retry.ts
  function backoffMs(attempt, base = 1e3, cap = 2e4) {
    return Math.min(cap, base * 2 ** attempt);
  }
  async function withRetries(fn, options) {
    let last;
    for (let attempt = 0; attempt < options.attempts; attempt += 1) {
      try {
        return await fn();
      } catch (error) {
        last = error;
        const more = attempt < options.attempts - 1;
        if (!more || !options.isRetryable(error)) throw error;
        await options.sleep(backoffMs(attempt, options.baseDelayMs ?? 1e3));
      }
    }
    throw last;
  }

  // src/core/youtube/auth.ts
  function readCookie(cookieHeader, name) {
    for (const part of cookieHeader.split(";")) {
      const index = part.indexOf("=");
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
  function readSidCookies(cookieHeader) {
    return {
      sapisid: readCookie(cookieHeader, "SAPISID"),
      secure1p: readCookie(cookieHeader, "__Secure-1PAPISID"),
      secure3p: readCookie(cookieHeader, "__Secure-3PAPISID")
    };
  }
  function parseDataSyncId(dataSyncId) {
    if (!dataSyncId) return { delegatedSessionId: null, userSessionId: null };
    const index = dataSyncId.indexOf("||");
    if (index === -1) return { delegatedSessionId: null, userSessionId: dataSyncId || null };
    const first = dataSyncId.slice(0, index);
    const second = dataSyncId.slice(index + 2);
    if (second) return { delegatedSessionId: first || null, userSessionId: second };
    return { delegatedSessionId: null, userSessionId: first || null };
  }
  function resolveUserSessionId(config) {
    if (config.USER_SESSION_ID) return config.USER_SESSION_ID;
    return parseDataSyncId(config.DATASYNC_ID).userSessionId;
  }
  async function sha1Hex(text) {
    const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  async function buildAuthorizationHeader(input) {
    const timestamp = String(Math.floor((input.nowMs ?? Date.now()) / 1e3));
    const sapisid = input.cookies.sapisid || input.cookies.secure3p;
    const schemes = [
      ["SAPISIDHASH", sapisid],
      ["SAPISID1PHASH", input.cookies.secure1p],
      ["SAPISID3PHASH", input.cookies.secure3p]
    ];
    const parts = [];
    for (const [scheme, sid] of schemes) {
      if (!sid) continue;
      const material = input.userSessionId ? `${input.userSessionId} ${timestamp} ${sid} ${input.origin}` : `${timestamp} ${sid} ${input.origin}`;
      const hex = await sha1Hex(material);
      parts.push(input.userSessionId ? `${scheme} ${timestamp}_${hex}_u` : `${scheme} ${timestamp}_${hex}`);
    }
    return parts.length ? parts.join(" ") : null;
  }

  // src/core/youtube/errors.ts
  var YouTubeRequestError = class extends Error {
    status;
    retryable;
    constructor(message, status, retryable) {
      super(message);
      this.name = "YouTubeRequestError";
      this.status = status;
      this.retryable = retryable;
    }
  };
  function isRetryableError(error) {
    return error instanceof YouTubeRequestError && error.retryable;
  }

  // src/core/youtube/text.ts
  function dig(node, ...path) {
    let current = node;
    for (const key of path) {
      if (!current || typeof current !== "object" || Array.isArray(current)) return void 0;
      current = current[key];
    }
    return current;
  }
  function readText(node) {
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (!node || typeof node !== "object" || Array.isArray(node)) return "";
    if (typeof node.simpleText === "string") return node.simpleText;
    if (typeof node.content === "string") return node.content;
    if (Array.isArray(node.runs)) {
      return node.runs.map((run) => run && typeof run === "object" && !Array.isArray(run) && typeof run.text === "string" ? run.text : "").join("");
    }
    const label = dig(node, "accessibility", "accessibilityData", "label");
    return typeof label === "string" ? label : "";
  }
  function normalizeUrl(url) {
    if (!url) return void 0;
    if (url.startsWith("//")) return `https:${url}`;
    return url;
  }
  function isVideoId(value) {
    return /^[A-Za-z0-9_-]{11}$/.test(value);
  }
  function isChannelId(value) {
    return /^UC[\w-]{22}$/.test(value);
  }
  function walk(node, visit) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, visit);
      return;
    }
    if (visit(node)) return;
    for (const value of Object.values(node)) walk(value, visit);
  }
  function bestThumbnail(node, targetWidth = 120) {
    if (!node || typeof node !== "object") return void 0;
    const list = Array.isArray(node) ? node : Array.isArray(node.thumbnails) ? node.thumbnails : Array.isArray(node.sources) ? node.sources : void 0;
    if (!list) return void 0;
    const thumbs = list.flatMap((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item) || typeof item.url !== "string") return [];
      return [{ url: item.url, width: typeof item.width === "number" ? item.width : void 0 }];
    });
    if (!thumbs.length) return void 0;
    const sized = thumbs.filter((thumb) => thumb.width != null);
    const pick = sized.find((thumb) => thumb.width >= targetWidth) ?? sized[sized.length - 1] ?? thumbs[thumbs.length - 1];
    return normalizeUrl(pick.url);
  }

  // src/core/youtube/channel-name.ts
  function missingChannelName(name, channelId) {
    const value = name?.trim() ?? "";
    if (!value) return true;
    if (value === channelId) return true;
    return isChannelId(value);
  }
  function usableChannelName(name, channelId) {
    return missingChannelName(name, channelId) ? void 0 : name?.trim();
  }
  function decodeXml(text) {
    return text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16))).replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  }
  function parseRssChannelName(xml) {
    const author = xml.match(/<author>([\s\S]*?)<\/author>/i)?.[1];
    const raw = author?.match(/<name>([\s\S]*?)<\/name>/i)?.[1];
    if (!raw) return void 0;
    const name = decodeXml(raw).trim();
    return name || void 0;
  }
  function parseChannelHeaderName(root) {
    let found;
    walk(root, (obj) => {
      const metadata = obj.channelMetadataRenderer;
      if (metadata && typeof metadata === "object" && !Array.isArray(metadata) && typeof metadata.title === "string" && metadata.title.trim()) {
        found = metadata.title.trim();
        return true;
      }
      const header = obj.c4TabbedHeaderRenderer;
      if (header && typeof header === "object" && !Array.isArray(header)) {
        const title = readText(header.title).trim();
        if (title) {
          found = title;
          return true;
        }
      }
      const page = obj.pageHeaderViewModel;
      if (page && typeof page === "object" && !Array.isArray(page)) {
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
  function textContent(node) {
    const content = node.content;
    return typeof content === "string" ? content.trim() : "";
  }
  async function enrichHistoryNames(entries, lookup) {
    const missing = /* @__PURE__ */ new Set();
    for (const entry of entries) {
      if (entry.channelId && missingChannelName(entry.channelName, entry.channelId)) missing.add(entry.channelId);
    }
    const resolved = /* @__PURE__ */ new Map();
    for (const channelId of missing) {
      try {
        const name = (await lookup(channelId))?.trim();
        if (name && !missingChannelName(name, channelId)) resolved.set(channelId, name);
      } catch {
      }
    }
    if (!resolved.size) return [...entries];
    return entries.map((entry) => {
      const name = entry.channelId ? resolved.get(entry.channelId) : void 0;
      return name ? { ...entry, channelName: name } : entry;
    });
  }

  // src/core/settings.ts
  var MIN_LOOKBACK = 10;
  var MAX_LOOKBACK = 50;
  var UPLOAD_CACHE_TTL_MS = 12 * 60 * 60 * 1e3;
  var DAY_MS = 864e5;
  var MIN_WINDOW_DAYS = 14;
  var MAX_WINDOW_DAYS = 365;
  var DEFAULT_WINDOW_DAYS = 90;
  var HISTORY_SAFETY_CAP = 1e4;
  var DEFAULT_UPLOAD_CAP = 150;
  var MIN_UPLOAD_CAP = 20;
  var MAX_UPLOAD_CAP = 500;
  var LEGACY_HISTORY_LIMIT = 2e3;
  var DEFAULT_SETTINGS = {
    lookback: 20,
    minSkipped: 8,
    minSkipPercent: 70,
    sortKey: "skipCount",
    sortDir: "desc",
    quickFilter: "suggested",
    query: "",
    windowDays: DEFAULT_WINDOW_DAYS,
    minRecentVideos: 3,
    halfLifeDays: 30,
    historyScanLimit: HISTORY_SAFETY_CAP,
    uploadSafetyCap: DEFAULT_UPLOAD_CAP,
    inactiveDays: 180,
    requestDelayMs: 450,
    bulkDelayMs: 1e3,
    uiMode: "simple"
  };
  var SORT_KEYS = ["skipCount", "skipRate", "watched", "latestUpload", "name"];
  var SORT_DIRS = ["asc", "desc"];
  var FILTERS = ["all", "suggested", "zero_watched", "inactive", "whitelisted"];
  function clampInt(value, min, max, fallback) {
    const number = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, Math.round(number)));
  }
  function oneOf(value, allowed, fallback) {
    return allowed.includes(value) ? value : fallback;
  }
  function readWindowDays(source) {
    const raw = source.windowDays ?? source.recencyWindowDays;
    return clampInt(raw, MIN_WINDOW_DAYS, MAX_WINDOW_DAYS, DEFAULT_SETTINGS.windowDays);
  }
  function readHistoryCap(source) {
    if (source.historyScanLimit === LEGACY_HISTORY_LIMIT && source.windowDays == null) return HISTORY_SAFETY_CAP;
    return clampInt(source.historyScanLimit, 100, 2e4, DEFAULT_SETTINGS.historyScanLimit);
  }
  function readMode(value) {
    return value === "advanced" ? "advanced" : "simple";
  }
  function sanitizeSettings(input) {
    const source = input ?? {};
    return {
      lookback: clampInt(source.lookback, MIN_LOOKBACK, MAX_LOOKBACK, DEFAULT_SETTINGS.lookback),
      minSkipped: clampInt(source.minSkipped, 0, 50, DEFAULT_SETTINGS.minSkipped),
      minSkipPercent: clampInt(source.minSkipPercent, 0, 100, DEFAULT_SETTINGS.minSkipPercent),
      sortKey: oneOf(source.sortKey, SORT_KEYS, DEFAULT_SETTINGS.sortKey),
      sortDir: oneOf(source.sortDir, SORT_DIRS, DEFAULT_SETTINGS.sortDir),
      quickFilter: oneOf(source.quickFilter, FILTERS, DEFAULT_SETTINGS.quickFilter),
      query: typeof source.query === "string" ? source.query.slice(0, 200) : "",
      windowDays: readWindowDays(source),
      minRecentVideos: clampInt(source.minRecentVideos, 1, 20, DEFAULT_SETTINGS.minRecentVideos),
      halfLifeDays: clampInt(source.halfLifeDays, 1, 365, DEFAULT_SETTINGS.halfLifeDays),
      historyScanLimit: readHistoryCap(source),
      uploadSafetyCap: clampInt(source.uploadSafetyCap, MIN_UPLOAD_CAP, MAX_UPLOAD_CAP, DEFAULT_SETTINGS.uploadSafetyCap),
      inactiveDays: clampInt(source.inactiveDays, 7, 3650, DEFAULT_SETTINGS.inactiveDays),
      requestDelayMs: clampInt(source.requestDelayMs, 200, 5e3, DEFAULT_SETTINGS.requestDelayMs),
      bulkDelayMs: clampInt(source.bulkDelayMs, 400, 8e3, DEFAULT_SETTINGS.bulkDelayMs),
      uiMode: readMode(source.uiMode)
    };
  }

  // src/core/time.ts
  var UNIT_MS = {
    minute: 6e4,
    hour: 36e5,
    day: DAY_MS,
    week: 7 * DAY_MS,
    month: 30 * DAY_MS,
    year: 365 * DAY_MS
  };
  var WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  var MONTHS = {
    jan: 0,
    january: 0,
    feb: 1,
    february: 1,
    mar: 2,
    march: 2,
    apr: 3,
    april: 3,
    may: 4,
    jun: 5,
    june: 5,
    jul: 6,
    july: 6,
    aug: 7,
    august: 7,
    sep: 8,
    sept: 8,
    september: 8,
    oct: 9,
    october: 9,
    nov: 10,
    november: 10,
    dec: 11,
    december: 11
  };
  var RELATIVE_TIME = /(?:(streamed|premiered|premieres|premiere|started|published)\s+)?(?:(an?)|(\d+))\s*(seconds?|minutes?|hours?|days?|weeks?|wks?|months?|years?|secs?|mins?|hrs?|mos?|yrs?|sec|min|hr|wk|mo|yr|[smhdwy])\s+ago\b/i;
  var UNIT_NAMES = {
    s: "second",
    sec: "second",
    secs: "second",
    second: "second",
    seconds: "second",
    m: "minute",
    min: "minute",
    mins: "minute",
    minute: "minute",
    minutes: "minute",
    h: "hour",
    hr: "hour",
    hrs: "hour",
    hour: "hour",
    hours: "hour",
    d: "day",
    day: "day",
    days: "day",
    w: "week",
    wk: "week",
    wks: "week",
    week: "week",
    weeks: "week",
    mo: "month",
    mos: "month",
    month: "month",
    months: "month",
    y: "year",
    yr: "year",
    yrs: "year",
    year: "year",
    years: "year"
  };
  function matchRelative(text) {
    if (!text) return null;
    const match = text.trim().match(RELATIVE_TIME);
    if (!match) return null;
    const amount = match[3] ? Number(match[3]) : 1;
    const token = match[4].toLowerCase();
    const unit = UNIT_NAMES[token];
    if (!unit || !Number.isFinite(amount)) return null;
    const abbreviated = !/^(seconds?|minutes?|hours?|days?|weeks?|months?|years?)$/.test(token);
    const prefix = match[1] ? `${match[1][0].toUpperCase()}${match[1].slice(1).toLowerCase()} ` : "";
    return { amount, unit, prefix, abbreviated, raw: match[0] };
  }
  function clean(text) {
    return text.trim().replace(/^(streamed|premiered|premieres|premiere|started|published)\s+/i, "");
  }
  function parseRelativeLabel(text, now) {
    const match = matchRelative(text);
    if (!match) return null;
    const size = UNIT_MS[match.unit];
    if (!size) return null;
    const word = match.amount === 1 ? match.unit : `${match.unit}s`;
    return {
      display: `${match.prefix}${match.amount} ${word} ago`,
      timestamp: now - match.amount * size,
      abbreviated: match.abbreviated
    };
  }
  function parseRelativeTime(text, now) {
    return parseRelativeLabel(text, now)?.timestamp ?? null;
  }
  function parseWeekday(text, now) {
    const index = WEEKDAYS.indexOf(text.toLowerCase());
    if (index < 0) return null;
    const date = new Date(now);
    let diff = (date.getDay() - index + 7) % 7;
    if (diff === 0) diff = 7;
    date.setDate(date.getDate() - diff);
    date.setHours(12, 0, 0, 0);
    return date.getTime();
  }
  function parseMonthDay(text, now) {
    const match = text.match(/^([A-Za-z]+)\s+(\d{1,2})(?:,\s*(\d{4}))?$/);
    if (!match) return null;
    const month = MONTHS[match[1].toLowerCase()];
    if (month == null) return null;
    const day = Number(match[2]);
    const current = new Date(now);
    let year = match[3] ? Number(match[3]) : current.getFullYear();
    const build = (y) => new Date(y, month, day, 12, 0, 0, 0);
    let date = build(year);
    if (date.getMonth() !== month || date.getDate() !== day) return null;
    if (!match[3] && date.getTime() > now) {
      year -= 1;
      date = build(year);
      if (date.getMonth() !== month || date.getDate() !== day) return null;
    }
    return date.getTime();
  }
  function parseHistoryHeader(label, now) {
    const text = clean(label);
    if (!text) return null;
    if (/^today$/i.test(text)) return now;
    if (/^yesterday$/i.test(text)) return now - DAY_MS;
    return parseWeekday(text, now) ?? parseRelativeTime(text, now) ?? parseMonthDay(text, now);
  }
  function formatIsoDate(timestamp) {
    const date = new Date(timestamp);
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }
  function formatWhen(timestamp, now) {
    const age = now - timestamp;
    if (age < 0) return formatIsoDate(timestamp);
    const days = Math.floor(age / DAY_MS);
    if (days <= 0) return "Today";
    if (days === 1) return "Yesterday";
    if (days < 14) return `${days} days ago`;
    if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
    return formatIsoDate(timestamp);
  }

  // src/core/youtube/parse.ts
  var VIDEOS_TAB_PARAMS = "EgZ2aWRlb3PyBgQKAjoA";
  var SUBSCRIPTIONS_BROWSE_ID = "FEchannels";
  var HISTORY_BROWSE_ID = "FEhistory";
  var DEFAULT_SUBSCRIBE_PARAMS = "EgIIARgAUAE=";
  var HISTORY_PAUSED_RE = /watch history is (off|paused)|history is paused|watch history isn.?t available|manage your watch history/i;
  function commandToken(node) {
    const direct = dig(node, "continuationCommand", "token");
    if (typeof direct === "string" && direct) return direct;
    const commands = dig(node, "commandExecutorCommand", "commands");
    if (!Array.isArray(commands)) return void 0;
    for (const command of commands) {
      const token = dig(command, "continuationCommand", "token");
      if (typeof token === "string" && token) return token;
    }
    return void 0;
  }
  function continuationDataToken(node) {
    if (!node || typeof node !== "object" || Array.isArray(node)) return void 0;
    for (const key of ["nextContinuationData", "reloadContinuationData"]) {
      const token = dig(node, key, "continuation");
      if (typeof token === "string" && token) return token;
    }
    return void 0;
  }
  function readContinuation(obj) {
    const item = obj.continuationItemRenderer;
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const fromEndpoint = commandToken(item.continuationEndpoint);
      if (fromEndpoint) return fromEndpoint;
      const fromButton = commandToken(dig(item, "button", "buttonRenderer", "command"));
      if (fromButton) return fromButton;
      const nested = continuationDataToken(item) ?? continuationDataToken(item.continuationEndpoint);
      if (nested) return nested;
    }
    return continuationDataToken(obj);
  }
  function findBrowseId(node) {
    let found;
    walk(node, (obj) => {
      const endpoint = obj.browseEndpoint;
      if (endpoint && typeof endpoint === "object" && !Array.isArray(endpoint)) {
        const id = endpoint.browseId;
        if (typeof id === "string" && isChannelId(id)) found = id;
      }
      return false;
    });
    return found;
  }
  function findEndpointParams(node, key) {
    let params;
    walk(node, (obj) => {
      const endpoint = obj[key];
      if (endpoint && typeof endpoint === "object" && !Array.isArray(endpoint) && typeof endpoint.params === "string") {
        params = endpoint.params;
      }
      return false;
    });
    return params;
  }
  function findProgress(node) {
    let found = null;
    walk(node, (obj) => {
      for (const key of ["percentDurationWatched", "startPercent", "percentWatched"]) {
        const value = obj[key];
        if (typeof value === "number" && value > 0 && value <= 100) found = value;
      }
      return false;
    });
    return found;
  }
  function textValue(value) {
    if (typeof value === "string") return value.trim();
    return readText(value).trim();
  }
  function dateCandidates(obj) {
    const values = [
      textValue(obj.content),
      textValue(obj.simpleText),
      textValue(obj.text),
      textValue(obj.accessibilityLabel),
      textValue(obj.accessibilityText),
      textValue(dig(obj, "accessibility", "accessibilityData", "label"))
    ];
    return values.filter((value, index) => value.length > 0 && value.length <= 80 && values.indexOf(value) === index);
  }
  function findPublishedText(node, now) {
    let best = "";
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
  var DURATION_TAIL = /\d[\d\s,:.-]*\b(?:hours?|hrs?|minutes?|mins?|seconds?|secs?|min|sec|hr)\b\s*$/i;
  function isChannelByline(text, title) {
    const value = text.trim();
    if (!value || value.length > 80) return false;
    const titleText = title.trim();
    if (titleText && titleText !== "Untitled" && value.toLowerCase().includes(titleText.toLowerCase())) return false;
    if (DURATION_TAIL.test(value)) return false;
    if (parseRelativeLabel(value, 0)) return false;
    if (/\bviews?\b|\bwatching\b|\bsubscribers?\b/i.test(value)) return false;
    if (/^[\d.,]+[KMB]?$/i.test(value)) return false;
    return true;
  }
  function extractChannelRef(node, title) {
    let channelId;
    let channelName;
    let avatarUrl;
    let nameRank = 99;
    const consider = (name, rank) => {
      if (!isChannelByline(name, title) || rank >= nameRank) return;
      channelName = name.trim();
      nameRank = rank;
    };
    walk(node, (obj) => {
      const id = findBrowseId(obj);
      if (!id) return false;
      if (!channelId) channelId = id;
      const describesVideo = findWatchId(obj) != null;
      for (const text of [textValue(obj.text), textValue(obj.simpleText), textValue(obj.content)]) {
        if (text) consider(text, describesVideo ? 6 : 1);
      }
      if (!describesVideo) {
        for (const label of [
          textValue(obj.accessibilityLabel),
          textValue(obj.accessibilityText),
          textValue(dig(obj, "accessibilityContext", "label")),
          textValue(dig(obj, "rendererContext", "accessibilityContext", "label"))
        ]) {
          if (label) consider(label, 3);
        }
      }
      if (!avatarUrl) {
        avatarUrl = bestThumbnail(dig(obj, "avatar", "avatarViewModel", "image")) ?? bestThumbnail(dig(obj, "avatarViewModel", "image")) ?? bestThumbnail(dig(obj, "avatar", "image")) ?? bestThumbnail(obj.avatar) ?? bestThumbnail(obj.image);
      }
      return false;
    });
    return { channelId, channelName, avatarUrl };
  }
  function findWatchId(node) {
    let found;
    walk(node, (obj) => {
      const endpoint = obj.watchEndpoint;
      if (endpoint && typeof endpoint === "object" && !Array.isArray(endpoint) && typeof endpoint.videoId === "string" && isVideoId(endpoint.videoId)) {
        found = endpoint.videoId;
      }
      return false;
    });
    return found;
  }
  function videoFromRenderer(renderer, now) {
    const directId = typeof renderer.videoId === "string" ? renderer.videoId : "";
    const videoId = isVideoId(directId) ? directId : findWatchId(renderer) ?? "";
    if (!isVideoId(videoId)) return null;
    const title = readText(renderer.title) || readText(renderer.headline) || "Untitled";
    const publishedText = findPublishedText(renderer, now);
    const bylineName = readText(renderer.ownerText) || readText(renderer.shortBylineText) || readText(renderer.longBylineText);
    const bylineId = findBrowseId(renderer.ownerText) ?? findBrowseId(renderer.shortBylineText) ?? findBrowseId(renderer.longBylineText);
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
      channelAvatarUrl: bestThumbnail(renderer.channelThumbnailSupportedRenderers) ?? bestThumbnail(dig(renderer, "channelThumbnailSupportedRenderers", "channelThumbnailWithLinkRenderer", "thumbnail")) ?? bestThumbnail(renderer.channelThumbnail) ?? linked.avatarUrl
    };
  }
  function videoFromLockup(lockup, now) {
    if (typeof lockup.contentType === "string" && lockup.contentType !== "LOCKUP_CONTENT_TYPE_VIDEO") return null;
    const contentId = typeof lockup.contentId === "string" ? lockup.contentId : "";
    const videoId = isVideoId(contentId) ? contentId : findWatchId(lockup) ?? "";
    if (!isVideoId(videoId)) return null;
    const title = readText(dig(lockup, "metadata", "lockupMetadataViewModel", "title")) || readText(lockup.title) || "Untitled";
    const publishedText = findPublishedText(lockup, now);
    const channel = extractChannelRef(lockup, title);
    const image = dig(lockup, "contentImage", "thumbnailViewModel", "image");
    return {
      videoId,
      title,
      publishedText,
      publishedAt: parseRelativeTime(publishedText, now),
      thumbnailUrl: bestThumbnail(image) ?? `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
      percentWatched: findProgress(lockup),
      channelId: channel.channelId,
      channelName: metadataRowByline(lockup, title) || channel.channelName,
      channelAvatarUrl: channel.avatarUrl
    };
  }
  function metadataRowByline(lockup, title) {
    const rows = dig(lockup, "metadata", "lockupMetadataViewModel", "metadata", "contentMetadataViewModel", "metadataRows");
    if (!Array.isArray(rows)) return void 0;
    for (const row of rows) {
      if (!row || typeof row !== "object" || Array.isArray(row) || !Array.isArray(row.metadataParts)) continue;
      for (const part of row.metadataParts) {
        if (!part || typeof part !== "object" || Array.isArray(part)) continue;
        const text = textValue(part.text);
        if (isChannelByline(text, title)) return text;
      }
    }
    return void 0;
  }
  function extractVideo(node, now) {
    if (!node || typeof node !== "object" || Array.isArray(node)) return null;
    const renderer = node.videoRenderer ?? node.gridVideoRenderer ?? node.compactVideoRenderer ?? node.videoWithContextRenderer ?? node.playlistVideoRenderer;
    if (renderer && typeof renderer === "object" && !Array.isArray(renderer)) return videoFromRenderer(renderer, now);
    if (node.lockupViewModel && typeof node.lockupViewModel === "object" && !Array.isArray(node.lockupViewModel)) {
      return videoFromLockup(node.lockupViewModel, now);
    }
    if (node.richItemRenderer && typeof node.richItemRenderer === "object" && !Array.isArray(node.richItemRenderer)) {
      const content = node.richItemRenderer.content;
      return extractVideo(content, now);
    }
    if (typeof node.videoId === "string") return videoFromRenderer(node, now);
    return null;
  }
  function channelFromRenderer(renderer) {
    const directId = typeof renderer.channelId === "string" ? renderer.channelId : "";
    const channelId = isChannelId(directId) ? directId : findBrowseId(renderer);
    if (!channelId) return null;
    return {
      channelId,
      name: readText(renderer.title) || channelId,
      avatarUrl: bestThumbnail(renderer.thumbnail, 88) ?? bestThumbnail(renderer.thumbnails, 88),
      unsubscribeParams: findEndpointParams(renderer, "unsubscribeEndpoint"),
      subscribeParams: findEndpointParams(renderer, "subscribeEndpoint")
    };
  }
  function parseSubscriptionPage(root) {
    const channels = [];
    const seen = /* @__PURE__ */ new Set();
    let continuation;
    walk(root, (obj) => {
      const renderer = obj.channelRenderer ?? obj.gridChannelRenderer ?? obj.channelListItemRenderer ?? obj.compactChannelRenderer;
      if (renderer && typeof renderer === "object" && !Array.isArray(renderer)) {
        const channel = channelFromRenderer(renderer);
        if (channel && !seen.has(channel.channelId)) {
          seen.add(channel.channelId);
          channels.push(channel);
        }
        const token2 = readContinuation(obj);
        if (token2) continuation = token2;
        return true;
      }
      const token = readContinuation(obj);
      if (token) continuation = token;
      return false;
    });
    return { channels, continuation };
  }
  function sortNewestFirst(videos) {
    return videos.map((video, index) => ({ video, index })).sort((a, b) => {
      if (a.video.publishedAt != null && b.video.publishedAt != null && a.video.publishedAt !== b.video.publishedAt) {
        return b.video.publishedAt - a.video.publishedAt;
      }
      return a.index - b.index;
    }).map((item) => item.video);
  }
  function parseUploadsPage(root, now) {
    const videos = [];
    const seen = /* @__PURE__ */ new Set();
    let continuation;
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
  function historyEntryFromVideo(video, label, watchedAt) {
    return {
      videoId: video.videoId,
      title: video.title,
      channelId: video.channelId,
      channelName: video.channelName,
      channelAvatarUrl: video.channelAvatarUrl,
      thumbnailUrl: video.thumbnailUrl,
      watchedAt,
      sectionLabel: label
    };
  }
  function parseHistoryPage(root, now) {
    const entries = [];
    const seen = /* @__PURE__ */ new Set();
    let continuation;
    let carryLabel = "";
    const push = (video, label, watchedAt) => {
      if (seen.has(video.videoId)) return;
      seen.add(video.videoId);
      entries.push(historyEntryFromVideo(video, label, watchedAt));
    };
    let sawSection = false;
    walk(root, (obj) => {
      if (!obj.itemSectionRenderer || typeof obj.itemSectionRenderer !== "object" || Array.isArray(obj.itemSectionRenderer)) {
        return false;
      }
      sawSection = true;
      const section = obj.itemSectionRenderer;
      const header = readText(dig(section, "header", "itemSectionHeaderRenderer", "title")) || readText(section.header);
      const label = header || carryLabel;
      if (header) carryLabel = header;
      const watchedAt = parseHistoryHeader(label, now);
      const contents = Array.isArray(section.contents) ? section.contents : [];
      for (const item of contents) {
        const video = extractVideo(item, now);
        if (video) push(video, label, watchedAt);
        if (item && typeof item === "object" && !Array.isArray(item)) {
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
        push(video, "", null);
        return true;
      });
    }
    const historyPaused = entries.length === 0 && HISTORY_PAUSED_RE.test(JSON.stringify(root));
    return { entries, continuation, historyPaused };
  }

  // src/core/youtube/session.ts
  function stringOrNull(value) {
    return typeof value === "string" && value ? value : null;
  }
  function cloneContext(value) {
    const fallback = { client: { clientName: "WEB", clientVersion: "2.20260101.00.00", hl: "en" } };
    try {
      const cloned = typeof structuredClone === "function" ? structuredClone(value) : JSON.parse(JSON.stringify(value));
      if (cloned && typeof cloned === "object" && cloned.client && typeof cloned.client === "object") {
        cloned.client.hl = "en";
        return cloned;
      }
    } catch {
    }
    return fallback;
  }
  async function readJson(response) {
    if (!response.ok) {
      let message = `YouTube request failed (${response.status})`;
      try {
        const body2 = await response.json();
        if (body2?.error?.message) message = body2.error.message;
      } catch {
      }
      throw new YouTubeRequestError(message, response.status, response.status === 429 || response.status >= 500);
    }
    let body;
    try {
      body = await response.json();
    } catch {
      throw new YouTubeRequestError("YouTube returned a response that was not JSON.", 502, true);
    }
    if (body && typeof body === "object") {
      const record = body;
      if (record.error) {
        const code = Number(record.error.code) || response.status || 400;
        throw new YouTubeRequestError(record.error.message || "YouTube API error", code, code === 429 || code >= 500);
      }
      if (record.success === false) throw new YouTubeRequestError("YouTube rejected the request.", 400, false);
    }
    return body;
  }
  function createPageSession(env) {
    const fetchImpl = env.fetchImpl ?? fetch;
    const now = env.now ?? Date.now;
    const sleep = env.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    async function post(endpoint, extra) {
      const attempt = async () => {
        const cfg = env.getYtcfg();
        if (!cfg) throw new YouTubeRequestError("YouTube config is not available. Reload the page while signed in.", 0, true);
        const context = cloneContext(cfg.get("INNERTUBE_CONTEXT"));
        const cookies = readSidCookies(env.getCookie());
        const userSessionId = resolveUserSessionId({
          USER_SESSION_ID: stringOrNull(cfg.get("USER_SESSION_ID")),
          DATASYNC_ID: stringOrNull(cfg.get("DATASYNC_ID"))
        });
        const authorization = await buildAuthorizationHeader({
          cookies,
          origin: env.origin,
          userSessionId,
          nowMs: now()
        });
        if (!authorization) throw new YouTubeRequestError("Sign in to YouTube to use ytman.", 401, false);
        const headers = {
          "content-type": "application/json",
          authorization,
          "x-origin": env.origin,
          "x-youtube-client-name": String(cfg.get("INNERTUBE_CONTEXT_CLIENT_NAME") ?? (env.origin.includes("m.youtube") ? 2 : 1)),
          "x-youtube-client-version": String(cfg.get("INNERTUBE_CLIENT_VERSION") ?? context.client.clientVersion ?? ""),
          "x-goog-authuser": String(cfg.get("SESSION_INDEX") ?? 0)
        };
        const delegated = stringOrNull(cfg.get("DELEGATED_SESSION_ID")) ?? parseDataSyncId(stringOrNull(cfg.get("DATASYNC_ID"))).delegatedSessionId;
        if (delegated) headers["x-goog-pageid"] = delegated;
        const visitor = stringOrNull(cfg.get("VISITOR_DATA"));
        if (visitor) headers["x-goog-visitor-id"] = visitor;
        if (cfg.get("LOGGED_IN") !== false) headers["x-youtube-bootstrap-logged-in"] = "true";
        const url = new URL(`${env.origin}/youtubei/v1/${endpoint}`);
        url.searchParams.set("prettyPrint", "false");
        const apiKey = stringOrNull(cfg.get("INNERTUBE_API_KEY"));
        if (apiKey) url.searchParams.set("key", apiKey);
        const response = await fetchImpl(url.toString(), {
          method: "POST",
          credentials: "include",
          headers,
          body: JSON.stringify({ context, ...extra })
        });
        return readJson(response);
      };
      return withRetries(attempt, { attempts: 4, sleep, isRetryable: isRetryableError, baseDelayMs: 1e3 });
    }
    return {
      async info() {
        const cfg = env.getYtcfg();
        const cookies = readSidCookies(env.getCookie());
        const loggedIn = Boolean(cookies.sapisid || cookies.secure3p) && cfg?.get("LOGGED_IN") !== false;
        return {
          loggedIn,
          origin: env.origin,
          clientName: String(cfg?.get("INNERTUBE_CLIENT_NAME") ?? ""),
          clientVersion: String(cfg?.get("INNERTUBE_CLIENT_VERSION") ?? "")
        };
      },
      async subscriptionPage(continuation) {
        const body = continuation ? { continuation } : { browseId: SUBSCRIPTIONS_BROWSE_ID };
        return parseSubscriptionPage(await post("browse", body));
      },
      async uploadsPage(channelId, continuation) {
        const body = continuation ? { continuation } : { browseId: channelId, params: VIDEOS_TAB_PARAMS };
        return parseUploadsPage(await post("browse", body), now());
      },
      async historyPage(continuation) {
        const body = continuation ? { continuation } : { browseId: HISTORY_BROWSE_ID };
        return parseHistoryPage(await post("browse", body), now());
      },
      async subscribe(channelId, params) {
        await post("subscription/subscribe", { channelIds: [channelId], params: params || DEFAULT_SUBSCRIBE_PARAMS });
      },
      async unsubscribe(channelId, params) {
        const body = { channelIds: [channelId] };
        if (params) body.params = params;
        await post("subscription/unsubscribe", body);
      },
      async channelTitle(channelId) {
        try {
          const response = await fetchImpl(`${env.origin}/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`, {
            credentials: "include"
          });
          if (response.ok) {
            const name = parseRssChannelName(await response.text());
            if (name) return name;
          }
        } catch {
        }
        try {
          const page = await post("browse", { browseId: channelId });
          return parseChannelHeaderName(page);
        } catch {
          return void 0;
        }
      }
    };
  }
  function asYtcfg(value) {
    if (!value || typeof value !== "object") return null;
    const candidate = value;
    if (typeof candidate.get === "function") return { get: (key) => candidate.get(key) };
    if (candidate.data_ && typeof candidate.data_ === "object") return { get: (key) => candidate.data_?.[key] };
    return null;
  }

  // src/core/storage/idb.ts
  var STORES = ["meta", "channels", "videos", "history", "sets"];
  function requestToPromise(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
    });
  }
  var IdbDriver = class _IdbDriver {
    constructor(db) {
      this.db = db;
    }
    static open(idb = indexedDB, name = "ytman") {
      return new Promise((resolve, reject) => {
        const request = idb.open(name, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          for (const store of STORES) {
            if (!db.objectStoreNames.contains(store)) db.createObjectStore(store);
          }
        };
        request.onsuccess = () => resolve(new _IdbDriver(request.result));
        request.onerror = () => reject(request.error ?? new Error("Could not open ytman storage"));
        request.onblocked = () => reject(new Error("ytman storage is blocked by another tab"));
      });
    }
    transaction(store, mode) {
      const transaction = this.db.transaction(store, mode);
      const done = new Promise((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed"));
        transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
      });
      return { objectStore: transaction.objectStore(store), done };
    }
    async get(store, key) {
      const { objectStore, done } = this.transaction(store, "readonly");
      const result = await requestToPromise(objectStore.get(key));
      await done;
      return result;
    }
    async set(store, key, value) {
      const { objectStore, done } = this.transaction(store, "readwrite");
      objectStore.put(value, key);
      await done;
    }
    async getAll(store) {
      const { objectStore, done } = this.transaction(store, "readonly");
      const result = await requestToPromise(objectStore.getAll());
      await done;
      return result ?? [];
    }
    async delete(store, key) {
      const { objectStore, done } = this.transaction(store, "readwrite");
      objectStore.delete(key);
      await done;
    }
    async clear(store) {
      const { objectStore, done } = this.transaction(store, "readwrite");
      objectStore.clear();
      await done;
    }
  };

  // src/core/storage/local-storage.ts
  var LocalStorageDriver = class {
    constructor(storage) {
      this.storage = storage;
    }
    fullKey(store, key) {
      return `ytman:${store}:${key}`;
    }
    async get(store, key) {
      const raw = this.storage.getItem(this.fullKey(store, key));
      if (raw == null) return void 0;
      return JSON.parse(raw);
    }
    async set(store, key, value) {
      this.storage.setItem(this.fullKey(store, key), JSON.stringify(value));
    }
    async getAll(store) {
      const prefix = `ytman:${store}:`;
      const values = [];
      for (let index = 0; index < this.storage.length; index += 1) {
        const key = this.storage.key(index);
        if (!key?.startsWith(prefix)) continue;
        const raw = this.storage.getItem(key);
        if (raw != null) values.push(JSON.parse(raw));
      }
      return values;
    }
    async delete(store, key) {
      this.storage.removeItem(this.fullKey(store, key));
    }
    async clear(store) {
      const prefix = `ytman:${store}:`;
      const keys = [];
      for (let index = 0; index < this.storage.length; index += 1) {
        const key = this.storage.key(index);
        if (key?.startsWith(prefix)) keys.push(key);
      }
      for (const key of keys) this.storage.removeItem(key);
    }
  };

  // src/core/storage/open.ts
  async function openStorage(idb = globalThis.indexedDB) {
    if (idb) {
      try {
        return await IdbDriver.open(idb);
      } catch (error) {
        console.error("ytman could not open IndexedDB", error);
      }
    }
    if (typeof localStorage !== "undefined") {
      try {
        return new LocalStorageDriver(localStorage);
      } catch (error) {
        console.error("ytman could not open localStorage", error);
      }
    }
    throw new Error("ytman could not open browser storage. Allow site data for YouTube and try again.");
  }

  // src/core/history-merge.ts
  function latestTime(a, b) {
    if (a == null) return b;
    if (b == null) return a;
    return Math.max(a, b);
  }
  function mergeHistoryEntries(a, b) {
    const watchedAt = latestTime(a.watchedAt, b.watchedAt);
    const preferred = watchedAt != null && b.watchedAt === watchedAt ? b : a;
    const other = preferred === a ? b : a;
    return {
      videoId: a.videoId,
      title: preferred.title || other.title,
      channelId: preferred.channelId || other.channelId,
      channelName: preferred.channelName || other.channelName,
      channelAvatarUrl: preferred.channelAvatarUrl || other.channelAvatarUrl,
      thumbnailUrl: preferred.thumbnailUrl || other.thumbnailUrl,
      watchedAt,
      sectionLabel: preferred.sectionLabel || other.sectionLabel
    };
  }
  function indexHistory(entries) {
    const map = /* @__PURE__ */ new Map();
    for (const entry of entries) {
      const existing = map.get(entry.videoId);
      map.set(entry.videoId, existing ? mergeHistoryEntries(existing, entry) : entry);
    }
    return map;
  }

  // src/core/storage/repository.ts
  var YtmanRepository = class {
    constructor(driver) {
      this.driver = driver;
    }
    async getSettings() {
      const stored = await this.driver.get("meta", "settings");
      return sanitizeSettings(stored);
    }
    async saveSettings(settings) {
      await this.driver.set("meta", "settings", sanitizeSettings(settings));
    }
    async saveChannels(channels) {
      for (const channel of channels) await this.driver.set("channels", channel.channelId, channel);
    }
    async getChannels() {
      return this.driver.getAll("channels");
    }
    async markUnsubscribed(channelId, at) {
      const existing = await this.driver.get("channels", channelId);
      if (!existing) return;
      existing.unsubscribedAt = at;
      await this.driver.set("channels", channelId, existing);
    }
    async saveVideos(entry) {
      await this.driver.set("videos", entry.channelId, entry);
    }
    async getAllVideos() {
      return this.driver.getAll("videos");
    }
    async saveHistoryEntries(entries) {
      for (const entry of entries) {
        const existing = await this.driver.get("history", entry.videoId);
        await this.driver.set("history", entry.videoId, existing ? mergeHistoryEntries(existing, entry) : entry);
      }
    }
    async getHistoryEntries() {
      return [...indexHistory(await this.driver.getAll("history")).values()];
    }
    async getCoverageFlags() {
      return this.driver.get("meta", "coverage");
    }
    async saveCoverageFlags(flags) {
      await this.driver.set("meta", "coverage", flags);
    }
    async getIdSet(name) {
      return await this.driver.get("sets", name) ?? [];
    }
    async setIdSet(name, ids) {
      await this.driver.set("sets", name, [...ids]);
    }
    async getCheckpoint() {
      return this.driver.get("meta", "checkpoint");
    }
    async saveCheckpoint(checkpoint) {
      await this.driver.set("meta", "checkpoint", checkpoint);
    }
    async saveLastExport(rows) {
      await this.driver.set("meta", "lastExport", rows);
    }
    async getLastExport() {
      return await this.driver.get("meta", "lastExport") ?? [];
    }
    async clearScanData() {
      await this.driver.clear("channels");
      await this.driver.clear("videos");
      await this.driver.clear("history");
      await this.driver.delete("meta", "checkpoint");
      await this.driver.delete("meta", "coverage");
    }
  };
  function toChannelRecord(channel, now) {
    return { ...channel, fetchedAt: now, source: "subscriptions" };
  }

  // src/core/queue/bulk-queue.ts
  function pacedDelay(baseMs, jitter) {
    const clamped = Math.min(1, Math.max(0, jitter));
    return Math.round(baseMs * (0.85 + clamped * 0.3));
  }
  var defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  var BulkQueue = class {
    constructor(items, options) {
      this.items = items;
      this.options = options;
    }
    stopped = false;
    stop() {
      this.stopped = true;
    }
    get isStopped() {
      return this.stopped;
    }
    async run() {
      const sleep = this.options.sleep ?? defaultSleep;
      const jitter = this.options.jitter ?? Math.random;
      const results = [];
      for (let index = 0; index < this.items.length; index += 1) {
        if (this.stopped) break;
        if (index > 0) {
          await sleep(pacedDelay(this.options.delayMs, jitter()));
          if (this.stopped) break;
        }
        const item = this.items[index];
        try {
          await this.options.worker(item, index);
          results.push({ item, ok: true });
          this.options.onProgress?.({ index, total: this.items.length, item, ok: true });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          results.push({ item, ok: false, error: message });
          this.options.onProgress?.({ index, total: this.items.length, item, ok: false, error: message });
        }
      }
      return results;
    }
  };

  // src/core/export/table.ts
  var EXPORT_COLUMNS = [
    "channelId",
    "name",
    "url",
    "watched",
    "wouldWatch",
    "skipped",
    "unknown",
    "skipPercent",
    "latestUpload",
    "whitelisted",
    "status"
  ];
  function csvCell(value) {
    let text = value == null ? "" : String(value);
    if (/^[=+\-@]/.test(text)) text = `'${text}`;
    if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
    return text;
  }
  function toCsv(rows) {
    const lines = [EXPORT_COLUMNS.join(",")];
    for (const row of rows) {
      lines.push(EXPORT_COLUMNS.map((column) => csvCell(row[column])).join(","));
    }
    return `${lines.join("\n")}
`;
  }
  function toJson(rows) {
    return `${JSON.stringify(rows, null, 2)}
`;
  }
  function channelUrl(channelId) {
    return `https://www.youtube.com/channel/${channelId}`;
  }
  function videoUrl(videoId) {
    return `https://www.youtube.com/watch?v=${videoId}`;
  }

  // src/ui/dom.ts
  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value == null) continue;
      if (key === "class") node.className = value;
      else node.setAttribute(key, value);
    }
    for (const child of children) node.append(child);
    return node;
  }
  function clear(node) {
    node.replaceChildren();
  }
  function remembersScroll(node) {
    return node.scrollTop > 0 || node.scrollLeft > 0;
  }
  function isScrollable(node) {
    const style = getComputedStyle(node);
    return /\b(auto|scroll)\b/.test(`${style.overflow} ${style.overflowY} ${style.overflowX}`);
  }
  function replaceChildrenPreservingScroll(container, nodes) {
    const saved = [];
    const seen = /* @__PURE__ */ new Set();
    const remember = (el2) => {
      if (!el2 || seen.has(el2) || !remembersScroll(el2)) return;
      seen.add(el2);
      saved.push({ el: el2, top: el2.scrollTop, left: el2.scrollLeft });
    };
    remember(container);
    let parent = container.parentElement;
    while (parent) {
      if (isScrollable(parent)) remember(parent);
      parent = parent.parentElement;
    }
    const scrolling = document.scrollingElement;
    if (scrolling instanceof HTMLElement) remember(scrolling);
    const fragment = document.createDocumentFragment();
    for (const node of nodes) fragment.append(node);
    container.replaceChildren(fragment);
    for (const item of saved) {
      if (item.top > 0) item.el.scrollTop = item.top;
      if (item.left > 0) item.el.scrollLeft = item.left;
    }
  }
  function letter(name) {
    const trimmed = name.trim();
    return trimmed ? trimmed.slice(0, 1).toUpperCase() : "?";
  }
  function avatar(url, name, className) {
    const wrap = el("span", { class: `${className}-wrap` });
    const fallback = el("span", { class: `${className}-fallback`, "aria-hidden": "true" }, [letter(name)]);
    if (!url) {
      wrap.append(fallback);
      return wrap;
    }
    const image = el("img", { class: className, alt: "", src: url, loading: "lazy" });
    image.addEventListener("error", () => {
      image.remove();
      fallback.hidden = false;
    });
    fallback.hidden = true;
    wrap.append(image, fallback);
    return wrap;
  }

  // src/ui/download.ts
  function downloadFile(filename, contents, mime) {
    const blob = new Blob([contents], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.rel = "noopener";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1e3);
  }
  function datedName(prefix, extension, now = /* @__PURE__ */ new Date()) {
    const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    return `${prefix}-${stamp}.${extension}`;
  }

  // src/core/scoring/coverage.ts
  var BUCKETS = [
    { label: "Last 7 days", maxDays: 7 },
    { label: "8\u201330 days", maxDays: 30 },
    { label: "31\u201390 days", maxDays: 90 },
    { label: "91\u2013365 days", maxDays: 365 },
    { label: "Older", maxDays: Number.POSITIVE_INFINITY }
  ];
  function bucketLabel(ageDays) {
    for (const bucket of BUCKETS) {
      if (ageDays <= bucket.maxDays) return bucket.label;
    }
    return "Older";
  }
  function emptyCoverage(now) {
    return {
      scannedCount: 0,
      uniqueCount: 0,
      oldestWatchedAt: null,
      newestWatchedAt: null,
      exhausted: false,
      historyPaused: false,
      buckets: BUCKETS.map((bucket) => ({ label: bucket.label, count: 0 })),
      updatedAt: now
    };
  }
  function computeCoverage(entries, flags, now) {
    const buckets = BUCKETS.map((bucket) => ({ label: bucket.label, count: 0 }));
    let undated = 0;
    let oldest = null;
    let newest = null;
    const seen = /* @__PURE__ */ new Set();
    for (const entry of entries) {
      seen.add(entry.videoId);
      if (entry.watchedAt == null) {
        undated += 1;
        continue;
      }
      if (oldest == null || entry.watchedAt < oldest) oldest = entry.watchedAt;
      if (newest == null || entry.watchedAt > newest) newest = entry.watchedAt;
      const ageDays = Math.max(0, (now - entry.watchedAt) / DAY_MS);
      const label = bucketLabel(ageDays);
      const bucket = buckets.find((item) => item.label === label);
      if (bucket) bucket.count += 1;
    }
    if (undated > 0) buckets.push({ label: "Undated", count: undated });
    return {
      scannedCount: flags.scannedCount,
      uniqueCount: seen.size,
      oldestWatchedAt: oldest,
      newestWatchedAt: newest,
      exhausted: flags.exhausted,
      historyPaused: flags.historyPaused,
      buckets,
      updatedAt: flags.updatedAt,
      continuation: flags.continuation
    };
  }
  function formatCoverage(coverage) {
    if (coverage.scannedCount === 0 && coverage.historyPaused) {
      return "Watch history is paused or unavailable. Missing videos are not counted as skips.";
    }
    if (coverage.scannedCount === 0) return "Watch history has not been scanned yet.";
    const oldest = coverage.oldestWatchedAt ? formatIsoDate(coverage.oldestWatchedAt) : "an unknown date";
    const reach = coverage.exhausted ? "reached the end of history" : "more history is still available";
    const paused = coverage.historyPaused ? " History is paused, so missing videos are not counted as skips." : "";
    const buckets = coverage.buckets.filter((bucket) => bucket.count > 0).map((bucket) => `${bucket.count} ${bucket.label.toLowerCase()}`).join(", ");
    const bucketText = buckets ? ` Buckets: ${buckets}.` : "";
    return `History scanned: ${coverage.uniqueCount} unique videos (${coverage.scannedCount} items) back to ${oldest}; ${reach}.${bucketText}${paused}`;
  }

  // src/core/window.ts
  function windowCutoffMs(now, windowDays) {
    return now - windowDays * DAY_MS;
  }
  function formatWindowLabel(windowDays, now) {
    return `Last ${windowDays} days (since ${formatIsoDate(windowCutoffMs(now, windowDays))})`;
  }
  function historyNeedsExtend(coverage, now, windowDays, safetyCap) {
    if (coverage.historyPaused || coverage.exhausted) return false;
    if (!coverage.continuation) return false;
    if (coverage.scannedCount >= safetyCap) return false;
    if (coverage.oldestWatchedAt == null) return true;
    return coverage.oldestWatchedAt > windowCutoffMs(now, windowDays);
  }
  function uploadScanCutoff(now, windowDays, coverage, safetyCap) {
    const windowCutoff = windowCutoffMs(now, windowDays);
    const hitCap = !coverage.exhausted && !coverage.historyPaused && coverage.scannedCount >= safetyCap && coverage.oldestWatchedAt != null && coverage.oldestWatchedAt > windowCutoff;
    if (hitCap && coverage.oldestWatchedAt != null) return Math.max(windowCutoff, coverage.oldestWatchedAt);
    return windowCutoff;
  }
  function videosInWindow(videos, cutoff) {
    return videos.filter((video) => video.publishedAt == null || video.publishedAt >= cutoff);
  }
  function cacheCoversCutoff(cache, cutoff, cap, now, ttlMs) {
    if (cache.error) return false;
    if (now - cache.fetchedAt >= ttlMs) return false;
    if (cache.videos.length >= cap) return true;
    if (cache.videos.some((video) => video.publishedAt != null && video.publishedAt < cutoff)) return true;
    if (cache.complete && !cache.continuation) return true;
    return false;
  }

  // src/ui/scan-panel.ts
  function renderScanPanel(host, target, options) {
    const variant = options?.variant ?? "full";
    const existing = target.firstElementChild;
    if (existing instanceof HTMLElement && existing.classList.contains("ytman-scan") && existing.dataset.variant === variant) {
      patchScanPanel(host, existing);
      return;
    }
    target.replaceChildren(buildScanPanel(host, variant));
  }
  function scanStatusText(host, snap) {
    const progress = snap.progress;
    let detail = "Not started";
    if (snap.status === "error") detail = snap.error || "Scan stopped because of an error";
    else if (snap.phase === "subs" && (snap.status === "running" || snap.status === "paused")) {
      detail = `Loading subscriptions \xB7 ${progress.subsFound} channels`;
    } else if (snap.phase === "history" && (snap.status === "running" || snap.status === "paused")) {
      detail = `Reading watch history \xB7 ${progress.historyScanned} videos`;
    } else if (snap.phase === "uploads" && (snap.status === "running" || snap.status === "paused")) {
      detail = `Channel uploads ${progress.uploadsDone}/${progress.uploadsTotal}${progress.uploadErrors ? ` \xB7 ${progress.uploadErrors} failed` : ""}`;
    } else if (snap.status === "done" && host.scan.needsDeeperHistory()) {
      detail = `History does not cover this window yet \xB7 ${progress.historyScanned} videos scanned`;
    } else if (snap.status === "done") {
      detail = `Scan complete \xB7 ${progress.subsFound} subscriptions`;
      if (progress.uploadErrors) detail += ` \xB7 ${progress.uploadErrors} channels failed`;
    } else if (progress.subsFound) {
      detail = `${progress.subsFound} subscriptions saved \xB7 scan is not finished`;
    }
    const prefix = snap.status === "running" ? "Scanning. " : snap.status === "paused" ? "Paused. " : "";
    return prefix + detail;
  }
  function patchScanPanel(host, panel) {
    const snap = host.scan.snapshot();
    const settings = host.getSettings();
    const status = panel.querySelector('[data-ytman-scan="status"]');
    if (status) status.textContent = scanStatusText(host, snap);
    const primary = panel.querySelector('[data-ytman-scan="primary"]');
    if (primary instanceof HTMLButtonElement) {
      const action = primaryScanAction(host);
      primary.textContent = action.label;
      primary.disabled = action.disabled;
    }
    if (panel.dataset.variant === "compact") return;
    const secondary = panel.querySelector('[data-ytman-scan="secondary"]');
    if (secondary instanceof HTMLButtonElement) {
      secondary.disabled = snap.status === "running" || host.isBulkRunning() || snap.progress.subsFound === 0;
    }
    const coverage = panel.querySelector('[data-ytman-scan="coverage"]');
    if (coverage) coverage.textContent = formatCoverage(snap.coverage);
    syncNumber(panel, "history", settings.historyScanLimit);
    syncNumber(panel, "uploads", settings.uploadSafetyCap);
    syncNumber(panel, "request", settings.requestDelayMs);
    syncNumber(panel, "bulk", settings.bulkDelayMs);
    const windowInput = panel.querySelector('[data-ytman-scan="window"]');
    const windowValue = panel.querySelector('[data-ytman-scan="window-value"]');
    if (windowInput instanceof HTMLInputElement) {
      const editing = document.activeElement === windowInput && Number(windowInput.value) !== settings.windowDays;
      if (!editing) {
        windowInput.value = String(settings.windowDays);
        if (windowValue) windowValue.textContent = formatWindowLabel(settings.windowDays, Date.now());
      }
    }
  }
  function syncNumber(panel, key, value) {
    const input = panel.querySelector(`[data-ytman-scan="${key}"]`);
    if (!(input instanceof HTMLInputElement)) return;
    if (document.activeElement === input && Number(input.value) !== value) return;
    input.value = String(value);
  }
  function buildScanPanel(host, variant) {
    const panel = el("section", { class: variant === "compact" ? "ytman-scan ytman-scan-compact" : "ytman-scan" });
    panel.dataset.variant = variant;
    const status = el("p", { class: "ytman-scan-status", "data-ytman-scan": "status" });
    const primary = el("button", { type: "button", class: "ytman-btn ytman-btn-primary", "data-ytman-scan": "primary" });
    primary.addEventListener("click", () => primaryScanAction(host).run());
    if (variant === "compact") {
      panel.append(primary, status);
      patchScanPanel(host, panel);
      return panel;
    }
    const secondary = el("button", { type: "button", class: "ytman-btn", "data-ytman-scan": "secondary" }, ["Start over"]);
    secondary.addEventListener("click", () => void confirmFresh(host));
    const coverage = el("p", { class: "ytman-muted", "data-ytman-scan": "coverage" });
    const depth = labeledNumber("History depth", "history", 100, 2e4, (value) => host.updateSettings({ historyScanLimit: value }));
    const uploadCap = labeledNumber("Uploads per channel", "uploads", MIN_UPLOAD_CAP, MAX_UPLOAD_CAP, (value) => host.updateSettings({ uploadSafetyCap: value }));
    const pace = el("details", { class: "ytman-details" });
    pace.append(el("summary", {}, ["Scan pace"]));
    pace.append(
      el("div", { class: "ytman-controls" }, [
        labeledNumber("Request delay (ms)", "request", 200, 5e3, (value) => host.updateSettings({ requestDelayMs: value })),
        labeledNumber("Bulk action delay (ms)", "bulk", 400, 8e3, (value) => host.updateSettings({ bulkDelayMs: value }))
      ])
    );
    const windowField = rangeField("Time window", (value) => host.updateSettings({ windowDays: value }));
    panel.append(status, coverage, el("div", { class: "ytman-row-actions" }, [primary, secondary]), windowField, depth, uploadCap, pace);
    patchScanPanel(host, panel);
    return panel;
  }
  function primaryScanAction(host) {
    const snap = host.scan.snapshot();
    const running = snap.status === "running";
    const pausedActive = snap.status === "paused" && host.scan.isActive();
    if (host.isBulkRunning()) return { label: "Scan", disabled: true, run: () => {
    } };
    if (running) return { label: "Pause", disabled: false, run: () => host.scan.pause() };
    if (pausedActive) return { label: "Resume", disabled: false, run: () => host.scan.resume() };
    if (snap.phase !== "done" && (snap.progress.subsFound > 0 || snap.phase !== "subs")) {
      return { label: "Resume", disabled: false, run: () => void host.scan.start("resume") };
    }
    if (host.scan.needsDeeperHistory()) return { label: "Scan more", disabled: false, run: () => void host.scan.scanForWindow() };
    return { label: "Scan", disabled: false, run: () => void host.scan.scanForWindow() };
  }
  async function confirmFresh(host) {
    const ok = await host.confirm({
      title: "Scan again from the start?",
      description: "This clears the saved subscription, upload, and history scan. Kept channels, dismissals, and \u201Cwould have watched\u201D marks stay.",
      confirmLabel: "Scan again",
      danger: true
    });
    if (ok) await host.scan.restart();
  }
  function labeledNumber(label, key, min, max, onChange) {
    const input = el("input", {
      type: "number",
      inputmode: "numeric",
      min: String(min),
      max: String(max),
      "data-ytman-scan": key
    });
    input.addEventListener("change", () => onChange(Number(input.value)));
    return el("label", { class: "ytman-field" }, [label, input]);
  }
  function rangeField(label, onChange) {
    const input = el("input", { type: "range", min: String(MIN_WINDOW_DAYS), max: String(MAX_WINDOW_DAYS), "aria-label": label, "data-ytman-scan": "window" });
    const output = el("span", { class: "ytman-range-value", "data-ytman-scan": "window-value" });
    input.addEventListener("input", () => {
      output.textContent = formatWindowLabel(Number(input.value), Date.now());
    });
    input.addEventListener("change", () => onChange(Number(input.value)));
    return el("label", { class: "ytman-field ytman-field-wide" }, [label, input, output]);
  }

  // src/core/scoring/classify.ts
  function historyIsUsable(coverage) {
    if (coverage.historyPaused) return false;
    if (coverage.exhausted) return true;
    return coverage.oldestWatchedAt != null;
  }
  function classifyVideo(video, context) {
    if ((video.percentWatched ?? 0) > 0 || context.watchedIds.has(video.videoId)) return "watched";
    if (context.wouldWatchIds.has(video.videoId)) return "would_watch";
    if (!historyIsUsable(context.coverage)) return "unknown";
    if (context.coverage.exhausted) return "skipped";
    if (video.publishedAt == null || context.coverage.oldestWatchedAt == null) return "unknown";
    if (video.publishedAt >= context.coverage.oldestWatchedAt) return "skipped";
    return "unknown";
  }
  function summarize(statuses) {
    let watched = 0;
    let wouldWatch = 0;
    let skipped = 0;
    let unknown = 0;
    for (const status of statuses) {
      if (status === "watched") watched += 1;
      else if (status === "would_watch") wouldWatch += 1;
      else if (status === "skipped") skipped += 1;
      else unknown += 1;
    }
    const total = statuses.length;
    const considered = watched + wouldWatch + skipped;
    return {
      watched,
      wouldWatch,
      skipped,
      unknown,
      total,
      considered,
      skipRate: considered === 0 ? 0 : skipped / considered
    };
  }
  function formatBreakdown(stats) {
    const parts = [
      `Watched: ${stats.watched}`,
      `Would watch: ${stats.wouldWatch}`,
      `Skipped: ${stats.skipped}`
    ];
    if (stats.unknown > 0) parts.push(`Unknown: ${stats.unknown}`);
    return parts.join(" \xB7 ");
  }
  function isSuggested(stats, threshold) {
    if (stats.considered === 0 || stats.total < 1) return false;
    if (threshold.applyMinSkipped !== false && stats.skipped < threshold.minSkipped) return false;
    return stats.skipRate * 100 >= threshold.minSkipPercent - 1e-6;
  }
  function isZeroWatched(stats) {
    if (!stats) return false;
    return stats.considered > 0 && stats.watched === 0;
  }
  function isInactive(input, now, inactiveDays) {
    if (!input.scanned) return false;
    if (input.videoCount === 0) return true;
    if (input.latestUploadAt == null) return false;
    return now - input.latestUploadAt >= inactiveDays * 864e5;
  }

  // src/core/scoring/filter.ts
  function matchesQuery(name, query) {
    const needle = query.trim().toLowerCase();
    if (!needle) return true;
    return name.toLowerCase().includes(needle);
  }
  function matchesFilter(channel, filter, query) {
    if (!matchesQuery(channel.name, query)) return false;
    switch (filter) {
      case "all":
        return true;
      case "suggested":
        return channel.suggested && !channel.whitelisted;
      case "zero_watched":
        return channel.zeroWatched;
      case "inactive":
        return channel.inactive;
      case "whitelisted":
        return channel.whitelisted;
      default:
        return true;
    }
  }
  function selectMatching(channels) {
    return channels.filter((channel) => !channel.whitelisted).map((channel) => channel.channelId);
  }
  function nullableNumber(value) {
    return value == null || Number.isNaN(value) ? null : value;
  }
  function compareNullable(a, b, dir) {
    if (a == null && b == null) return 0;
    if (a == null) return 1;
    if (b == null) return -1;
    const diff = a - b;
    return dir === "asc" ? diff : -diff;
  }
  function compareChannels(a, b, key, dir) {
    if (key === "name") {
      const diff = a.name.localeCompare(b.name);
      return dir === "asc" ? diff : -diff;
    }
    let primary = 0;
    if (key === "skipCount") primary = compareNullable(nullableNumber(a.stats?.skipped), nullableNumber(b.stats?.skipped), dir);
    else if (key === "skipRate") {
      const rate = (channel) => channel.stats && channel.stats.considered > 0 ? channel.stats.skipRate : null;
      primary = compareNullable(rate(a), rate(b), dir);
    } else if (key === "watched") primary = compareNullable(nullableNumber(a.stats?.watched), nullableNumber(b.stats?.watched), dir);
    else primary = compareNullable(a.latestUploadAt, b.latestUploadAt, dir);
    if (primary !== 0) return primary;
    return a.name.localeCompare(b.name);
  }
  function sortChannels(channels, key, dir) {
    return [...channels].sort((a, b) => compareChannels(a, b, key, dir));
  }

  // src/features/sub-cleaner/view-model.ts
  function unsubscribeSummary(unsubscribe, kept) {
    return `${unsubscribe} to unsubscribe \xB7 ${kept} kept`;
  }
  function latestUploadAt(videos) {
    let latest = null;
    for (const video of videos) {
      if (video.publishedAt == null) continue;
      if (latest == null || video.publishedAt > latest) latest = video.publishedAt;
    }
    return latest;
  }
  function percentLabel(stats) {
    if (!stats || stats.considered === 0) return "\u2014";
    return `${Math.round(stats.skipRate * 100)}%`;
  }
  function buildCleanerView(input) {
    const context = {
      watchedIds: input.watchedIds,
      wouldWatchIds: input.wouldWatchIds,
      coverage: input.coverage
    };
    const cutoff = windowCutoffMs(input.now, input.settings.windowDays);
    const applyMinSkipped = input.settings.uiMode === "advanced";
    const built = [];
    for (const channel of input.channels) {
      if (channel.source !== "subscriptions" || channel.unsubscribedAt) continue;
      const cache = input.videosByChannel.get(channel.channelId);
      const uploadsScanned = Boolean(cache && !cache.error);
      const windowVideos = cache ? videosInWindow(cache.videos, cutoff) : [];
      const statuses = uploadsScanned ? windowVideos.map((video) => classifyVideo(video, context)) : [];
      const stats = uploadsScanned ? summarize(statuses) : null;
      const latest = cache ? latestUploadAt(cache.videos) : null;
      const whitelisted = input.whitelist.has(channel.channelId);
      const suggested = stats ? isSuggested(stats, {
        minSkipped: input.settings.minSkipped,
        minSkipPercent: input.settings.minSkipPercent,
        applyMinSkipped
      }) : false;
      const inactive = isInactive(
        { scanned: uploadsScanned, videoCount: cache?.videos.length ?? 0, latestUploadAt: latest },
        input.now,
        input.settings.inactiveDays
      );
      const zeroWatched = isZeroWatched(stats);
      const newest = windowVideos[0];
      let latestUploadLabel = "Not scanned";
      if (cache?.error) latestUploadLabel = "Could not load";
      else if (uploadsScanned && (cache?.videos.length ?? 0) === 0) latestUploadLabel = "No videos found";
      else if (uploadsScanned && windowVideos.length === 0) latestUploadLabel = "No videos in this window";
      else if (newest?.publishedText) latestUploadLabel = newest.publishedText;
      else if (latest != null) latestUploadLabel = formatWhen(latest, input.now);
      else if (uploadsScanned) latestUploadLabel = "Date unavailable";
      built.push({
        channelId: channel.channelId,
        name: channel.name,
        url: channelUrl(channel.channelId),
        avatarUrl: channel.avatarUrl,
        whitelisted,
        selectable: !whitelisted,
        stats,
        latestUploadAt: latest,
        suggested,
        inactive,
        zeroWatched,
        breakdown: stats ? formatBreakdown(stats) : cache?.error ? cache.error : "Recent videos not scanned yet",
        skipPercentLabel: percentLabel(stats),
        latestUploadLabel,
        error: cache?.error,
        uploadsScanned,
        unsubscribeParams: channel.unsubscribeParams,
        videos: windowVideos.map((video, index) => ({
          videoId: video.videoId,
          title: video.title,
          url: videoUrl(video.videoId),
          thumbnailUrl: video.thumbnailUrl,
          publishedLabel: video.publishedText || (video.publishedAt != null ? formatWhen(video.publishedAt, input.now) : "Unknown date"),
          status: statuses[index] ?? "unknown",
          wouldWatch: input.wouldWatchIds.has(video.videoId) && statuses[index] !== "watched"
        }))
      });
    }
    let unsubscribeCount = 0;
    const candidates = [];
    for (const row of built) {
      if (!row.suggested || row.whitelisted) continue;
      unsubscribeCount += 1;
      candidates.push(row);
    }
    const keptCount = built.length - unsubscribeCount;
    const filtered = built.filter((row) => matchesFilter(row, input.settings.quickFilter, input.settings.query));
    const rows = sortChannels(filtered, input.settings.sortKey, input.settings.sortDir);
    return {
      rows,
      unsubscribeRows: sortChannels(candidates, "skipRate", "desc"),
      totalChannels: built.length,
      selectableIds: selectMatching(rows),
      unsubscribeCount,
      keptCount
    };
  }
  function exportRowFromChannel(row, status = "") {
    return {
      channelId: row.channelId,
      name: row.name,
      url: row.url,
      watched: row.stats?.watched ?? "",
      wouldWatch: row.stats?.wouldWatch ?? "",
      skipped: row.stats?.skipped ?? "",
      unknown: row.stats?.unknown ?? "",
      skipPercent: row.skipPercentLabel,
      latestUpload: row.latestUploadLabel,
      whitelisted: row.whitelisted,
      status
    };
  }

  // src/features/sub-cleaner/tool.ts
  var FILTERS2 = [
    { id: "suggested", label: "Suggested" },
    { id: "all", label: "All" },
    { id: "zero_watched", label: "0 watched" },
    { id: "inactive", label: "Inactive" },
    { id: "whitelisted", label: "Kept" }
  ];
  var SORTS = [
    { id: "skipCount", label: "Skip count" },
    { id: "skipRate", label: "Skip rate" },
    { id: "watched", label: "Watched count" },
    { id: "latestUpload", label: "Latest upload" },
    { id: "name", label: "Channel name" }
  ];
  var STATUS_LABEL = {
    watched: "Watched",
    would_watch: "Would watch",
    skipped: "Unwatched",
    unknown: "Not in scanned history"
  };
  var subCleanerTool = {
    id: "sub-cleaner",
    label: "Subscriptions",
    hint: "Find channels you keep skipping",
    mount(container, host) {
      const expanded = /* @__PURE__ */ new Set();
      const selected = /* @__PURE__ */ new Set();
      let timer = 0;
      let listKey = "";
      const view = () => {
        const snap = host.scan.snapshot();
        return buildCleanerView({
          channels: snap.channels,
          videosByChannel: snap.videos,
          watchedIds: snap.watchedIds,
          wouldWatchIds: host.marks.wouldWatch,
          whitelist: host.marks.whitelist,
          coverage: snap.coverage,
          settings: host.getSettings(),
          now: Date.now()
        });
      };
      const root = el("div", { class: "ytman-tool" });
      const scanHost = el("div");
      const minSkipped = rangeControl("Minimum skipped", 0, 50, (value) => host.updateSettings({ minSkipped: value }));
      const minRate = rangeControl("Minimum skip rate", 0, 100, (value) => host.updateSettings({ minSkipPercent: value }));
      const inactive = rangeControl("Inactive after", 30, 365, (value) => host.updateSettings({ inactiveDays: value }));
      const sort = el("select", { "data-ytman-focus": "sort" });
      for (const option of SORTS) sort.append(el("option", { value: option.id }, [option.label]));
      sort.addEventListener("change", () => {
        const key = sort.value;
        host.updateSettings({ sortKey: key, sortDir: key === "name" ? "asc" : "desc" });
      });
      const direction = el("button", { type: "button", class: "ytman-btn" });
      direction.addEventListener("click", () => host.updateSettings({ sortDir: host.getSettings().sortDir === "asc" ? "desc" : "asc" }));
      const search = el("input", {
        type: "search",
        placeholder: "Search channels",
        "data-ytman-focus": "search",
        autocapitalize: "off",
        autocomplete: "off"
      });
      search.addEventListener("input", () => host.updateSettings({ query: search.value }));
      const chips = /* @__PURE__ */ new Map();
      const chipRow = el("div", { class: "ytman-chips", role: "group", "aria-label": "Quick filters" });
      for (const filter of FILTERS2) {
        const button = el("button", { type: "button", class: "ytman-chip" }, [filter.label]);
        button.addEventListener("click", () => host.updateSettings({ quickFilter: filter.id }));
        chips.set(filter.id, button);
        chipRow.append(button);
      }
      const filters = el("details", { class: "ytman-details" });
      filters.open = true;
      filters.append(
        el("summary", {}, ["Filters and thresholds"]),
        el("div", { class: "ytman-controls" }, [
          minSkipped.root,
          minRate.root,
          inactive.root,
          el("label", { class: "ytman-field" }, ["Sort", sort]),
          el("label", { class: "ytman-field" }, ["Direction", direction]),
          el("label", { class: "ytman-field ytman-field-wide" }, ["Search", search]),
          chipRow
        ])
      );
      const summary = el("p");
      const selectAll = el("button", { type: "button", class: "ytman-btn" });
      selectAll.addEventListener("click", () => {
        const data = view();
        const allSelected = data.selectableIds.length > 0 && data.selectableIds.every((id) => selected.has(id));
        if (allSelected) for (const id of data.selectableIds) selected.delete(id);
        else for (const id of data.selectableIds) selected.add(id);
        refresh();
      });
      const list = el("div", { class: "ytman-list" });
      const exportCsv = el("button", { type: "button", class: "ytman-btn" });
      const exportJson = el("button", { type: "button", class: "ytman-btn" });
      const unsubscribe = el("button", { type: "button", class: "ytman-btn ytman-btn-danger" });
      exportCsv.addEventListener("click", () => exportRows("csv"));
      exportJson.addEventListener("click", () => exportRows("json"));
      unsubscribe.addEventListener("click", () => void unsubscribeSelected());
      root.append(
        scanHost,
        el("p", { class: "ytman-note" }, [
          "A recent upload counts as skipped only when the scanned watch history shows you did not watch it. Mark \u201CWould have watched\u201D when a video never reached your feed \u2014 those do not count as skips. Kept channels stay out of bulk unsubscribe."
        ]),
        filters,
        el("div", { class: "ytman-list-head" }, [summary, selectAll]),
        list,
        el("div", { class: "ytman-actions" }, [exportCsv, exportJson, unsubscribe])
      );
      function listSignature(data) {
        const lines = [data.totalChannels ? "channels" : "none", String(data.rows.length)];
        for (const row of data.rows) {
          lines.push(
            [
              row.channelId,
              row.name,
              row.skipPercentLabel,
              row.breakdown,
              row.latestUploadLabel,
              row.whitelisted ? "1" : "0",
              row.suggested ? "1" : "0",
              row.selectable ? "1" : "0",
              selected.has(row.channelId) ? "1" : "0",
              expanded.has(row.channelId) ? "1" : "0",
              row.avatarUrl ?? "",
              row.error ?? ""
            ].join("|")
          );
          if (!expanded.has(row.channelId)) continue;
          for (const video of row.videos) {
            lines.push([video.videoId, video.title, video.status, video.wouldWatch ? "1" : "0", video.publishedLabel, video.thumbnailUrl ?? ""].join("|"));
          }
        }
        return lines.join("\n");
      }
      function refresh() {
        const settings = host.getSettings();
        const data = view();
        renderScanPanel(host, scanHost);
        syncRange(minSkipped, settings.minSkipped, String(settings.minSkipped));
        syncRange(minRate, settings.minSkipPercent, `${settings.minSkipPercent}%`);
        syncRange(inactive, settings.inactiveDays, `${settings.inactiveDays} days`);
        if (document.activeElement !== sort) sort.value = settings.sortKey;
        direction.textContent = settings.sortDir === "asc" ? "Low to high" : "High to low";
        if (document.activeElement !== search) search.value = settings.query;
        for (const filter of FILTERS2) {
          const button = chips.get(filter.id);
          if (!button) continue;
          const on = settings.quickFilter === filter.id;
          button.className = on ? "ytman-chip is-on" : "ytman-chip";
          button.setAttribute("aria-pressed", on ? "true" : "false");
        }
        const allSelected = data.selectableIds.length > 0 && data.selectableIds.every((id) => selected.has(id));
        summary.textContent = `${selected.size} selected \xB7 ${data.rows.length} shown \xB7 ${data.totalChannels} subscriptions`;
        selectAll.textContent = allSelected ? "Clear selection" : "Select all matching";
        selectAll.disabled = data.selectableIds.length === 0;
        exportCsv.textContent = selected.size ? "Export selected CSV" : "Export shown CSV";
        exportJson.textContent = selected.size ? "Export selected JSON" : "Export shown JSON";
        const eligibleCount = data.rows.filter((row) => selected.has(row.channelId) && row.selectable).length;
        unsubscribe.textContent = `Unsubscribe selected (${eligibleCount})`;
        unsubscribe.disabled = eligibleCount === 0 || host.isBulkRunning();
        const key = listSignature(data);
        if (key !== listKey) {
          listKey = key;
          const nodes = data.rows.length ? data.rows.map(renderRow) : [emptyState(data)];
          replaceChildrenPreservingScroll(list, nodes);
        }
      }
      function emptyState(data) {
        return el("div", { class: "ytman-empty" }, [
          el("h3", {}, [data.totalChannels ? "Nothing matches these filters" : "No subscriptions scanned yet"]),
          el("p", {}, [
            data.totalChannels ? "Try All, or lower the skip threshold. Kept channels are hidden from Suggested." : "Scan loads your subscriptions, then watch history, then each channel\u2019s recent uploads. You can pause and come back."
          ])
        ]);
      }
      function renderRow(row) {
        const article = el("article", { class: `ytman-row${row.whitelisted ? " is-kept" : ""}${row.suggested ? " is-suggested" : ""}` });
        const checkbox = el("input", { type: "checkbox", "aria-label": `Select ${row.name}` });
        checkbox.checked = selected.has(row.channelId);
        checkbox.disabled = !row.selectable;
        checkbox.addEventListener("change", () => {
          if (!row.selectable) return;
          if (checkbox.checked) selected.add(row.channelId);
          else selected.delete(row.channelId);
          refresh();
        });
        const link = el("a", { class: "ytman-name", href: row.url, target: "_blank", rel: "noopener noreferrer" }, [row.name]);
        link.addEventListener("click", (event) => event.stopPropagation());
        const open = expanded.has(row.channelId);
        const toggle = el("button", { type: "button", class: "ytman-expand", "aria-expanded": open ? "true" : "false" }, [
          open ? "Hide videos" : "Recent videos"
        ]);
        toggle.addEventListener("click", () => {
          if (open) expanded.delete(row.channelId);
          else expanded.add(row.channelId);
          refresh();
        });
        const keep = el("button", { type: "button", class: "ytman-keep", "aria-pressed": row.whitelisted ? "true" : "false" }, [
          row.whitelisted ? "Kept" : "Keep"
        ]);
        keep.addEventListener("click", () => {
          if (!host.marks.whitelist.has(row.channelId)) selected.delete(row.channelId);
          void host.marks.toggleWhitelist(row.channelId);
        });
        const head = el("div", { class: "ytman-row-head" }, [
          el("label", { class: "ytman-check" }, [checkbox]),
          el("div", { class: "ytman-identity" }, [
            avatar(row.avatarUrl, row.name, "ytman-avatar"),
            el("div", { class: "ytman-row-text" }, [
              el("div", { class: "ytman-name-line" }, [link, el("span", { class: "ytman-pct" }, [row.skipPercentLabel])]),
              el("div", { class: "ytman-breakdown" }, [row.breakdown]),
              el("div", { class: "ytman-meta" }, [`Latest upload: ${row.latestUploadLabel}`])
            ])
          ]),
          el("div", { class: "ytman-row-buttons" }, [keep, toggle])
        ]);
        article.append(head);
        if (!open) return article;
        const videos = el("div", { class: "ytman-videos" });
        if (!row.videos.length) {
          videos.append(el("p", { class: "ytman-muted" }, [row.error || "No videos in this window."]));
        }
        for (const video of row.videos) {
          const title = el("a", { href: video.url, target: "_blank", rel: "noopener noreferrer", class: "ytman-video-title" }, [video.title]);
          const badge = el("span", { class: `ytman-badge ytman-badge-${video.status}` }, [STATUS_LABEL[video.status] ?? video.status]);
          const body = el("div", { class: "ytman-video-body" }, [
            title,
            el("div", { class: "ytman-video-meta" }, [el("span", {}, [video.publishedLabel]), badge])
          ]);
          if (video.status !== "watched") {
            const mark = el(
              "button",
              { type: "button", class: "ytman-btn ytman-would", "aria-pressed": video.wouldWatch ? "true" : "false" },
              ["Would have watched"]
            );
            mark.addEventListener("click", () => void host.marks.toggleWouldWatch(video.videoId));
            body.append(mark);
          }
          videos.append(el("div", { class: "ytman-video" }, [avatar(video.thumbnailUrl, video.title, "ytman-thumb"), body]));
        }
        article.append(videos);
        return article;
      }
      function chosenRows() {
        const data = view();
        return data.rows.filter((row) => selected.has(row.channelId) && !row.whitelisted && !host.marks.whitelist.has(row.channelId));
      }
      function exportRows(kind) {
        const data = view();
        const exported = (selected.size ? data.rows.filter((row) => selected.has(row.channelId)) : data.rows).map((row) => exportRowFromChannel(row));
        const contents = kind === "csv" ? toCsv(exported) : toJson(exported);
        host.exportFile(datedName("ytman-channels", kind), contents, kind === "csv" ? "text/csv" : "application/json");
      }
      async function unsubscribeSelected() {
        const chosen = chosenRows();
        if (!chosen.length) {
          host.notify("Select at least one channel that is not kept.");
          return;
        }
        const confirmed = await host.confirm({
          title: `Unsubscribe from ${chosen.length} ${chosen.length === 1 ? "channel" : "channels"}?`,
          description: "Kept channels are excluded. ytman unsubscribes through your signed-in YouTube session, one channel at a time. You can stop partway through.",
          items: chosen.map((row) => row.name),
          confirmLabel: `Unsubscribe from ${chosen.length}`,
          danger: true
        });
        if (!confirmed) return;
        host.setBulkRunning(true);
        refresh();
        const dialog = host.progress("Unsubscribing");
        const queue = new BulkQueue(chosen, {
          delayMs: host.getSettings().bulkDelayMs,
          worker: async (row) => {
            if (host.marks.whitelist.has(row.channelId)) throw new Error("This channel is kept.");
            await host.session.unsubscribe(row.channelId, row.unsubscribeParams);
            await host.scan.noteUnsubscribed(row.channelId, Date.now());
            selected.delete(row.channelId);
          },
          onProgress: (event) => {
            dialog.setStatus(`${event.index + 1} of ${event.total}: ${event.item.name}`);
            dialog.log(`${event.ok ? "Unsubscribed" : "Failed"}: ${event.item.name}${event.error ? ` \u2014 ${event.error}` : ""}`, event.ok);
          }
        });
        dialog.onStop(() => queue.stop());
        try {
          const results = await queue.run();
          const exported = results.map((result) => exportRowFromChannel(result.item, result.ok ? "unsubscribed" : `error: ${result.error ?? ""}`));
          await host.repo.saveLastExport(exported);
          const failed = results.filter((result) => !result.ok).length;
          dialog.setStatus(`Finished. ${results.length - failed} unsubscribed, ${failed} failed.`);
          dialog.addAction("Export CSV", () => host.exportFile(datedName("ytman-unsubscribed", "csv"), toCsv(exported), "text/csv"));
          dialog.addAction("Export JSON", () => host.exportFile(datedName("ytman-unsubscribed", "json"), toJson(exported), "application/json"));
        } finally {
          dialog.finish();
          host.setBulkRunning(false);
          refresh();
        }
      }
      const schedule = () => {
        window.clearTimeout(timer);
        timer = window.setTimeout(refresh, 200);
      };
      const onRender = () => refresh();
      container.addEventListener("ytman-render", onRender);
      const unsubScan = host.scan.subscribe(schedule);
      const unsubMarks = host.marks.subscribe(refresh);
      clear(container);
      container.append(root);
      refresh();
      return () => {
        window.clearTimeout(timer);
        container.removeEventListener("ytman-render", onRender);
        unsubScan();
        unsubMarks();
      };
    }
  };
  function rangeControl(label, min, max, onChange) {
    const input = el("input", { type: "range", min: String(min), max: String(max) });
    const output = el("span", { class: "ytman-range-value" });
    input.addEventListener("change", () => onChange(Number(input.value)));
    input.addEventListener("input", () => {
      output.textContent = input.value;
    });
    return { root: el("label", { class: "ytman-field" }, [label, input, output]), input, output };
  }
  function syncRange(control, value, display) {
    const editing = document.activeElement === control.input && Number(control.input.value) !== value;
    if (editing) return;
    control.input.value = String(value);
    control.output.textContent = display;
  }

  // src/core/scoring/recommend.ts
  function recencyWeight(ageMs, halfLifeDays) {
    const age = Math.max(0, ageMs);
    if (halfLifeDays <= 0) return 1;
    return 0.5 ** (age / (halfLifeDays * DAY_MS));
  }
  function inRecencyWindow(watchedAt, now, windowDays) {
    const age = now - watchedAt;
    return age <= windowDays * DAY_MS;
  }
  function recommendChannels(options) {
    const grouped = /* @__PURE__ */ new Map();
    const names = /* @__PURE__ */ new Map();
    for (const entry of options.entries) {
      if (!entry.channelId || entry.watchedAt == null) continue;
      if (!inRecencyWindow(entry.watchedAt, options.now, options.windowDays)) continue;
      if (options.subscribedIds.has(entry.channelId)) continue;
      let videos = grouped.get(entry.channelId);
      if (!videos) {
        videos = /* @__PURE__ */ new Map();
        grouped.set(entry.channelId, videos);
      }
      const previous = videos.get(entry.videoId);
      if (!previous || (previous.watchedAt ?? 0) < entry.watchedAt) videos.set(entry.videoId, entry);
      const meta = names.get(entry.channelId);
      const named = usableChannelName(entry.channelName, entry.channelId);
      if (!meta || entry.watchedAt >= meta.seenAt) {
        names.set(entry.channelId, {
          name: named || meta && usableChannelName(meta.name, entry.channelId) || entry.channelId,
          avatarUrl: entry.channelAvatarUrl || meta?.avatarUrl,
          seenAt: entry.watchedAt
        });
      } else {
        if (named && !usableChannelName(meta.name, entry.channelId)) meta.name = named;
        if (!meta.avatarUrl && entry.channelAvatarUrl) meta.avatarUrl = entry.channelAvatarUrl;
      }
    }
    const recommendations = [];
    for (const [channelId, videos] of grouped) {
      const dismissed = options.dismissedIds.has(channelId);
      if (dismissed && !options.includeDismissed) continue;
      if (videos.size < options.minUniqueVideos) continue;
      let score = 0;
      let lastWatchedAt = 0;
      const videoIds = [];
      for (const video of videos.values()) {
        const watchedAt = video.watchedAt ?? 0;
        score += recencyWeight(options.now - watchedAt, options.halfLifeDays);
        if (watchedAt > lastWatchedAt) lastWatchedAt = watchedAt;
        videoIds.push(video.videoId);
      }
      const meta = names.get(channelId);
      recommendations.push({
        channelId,
        channelName: meta?.name || channelId,
        avatarUrl: meta?.avatarUrl,
        uniqueVideos: videos.size,
        lastWatchedAt,
        lastWatchedLabel: formatWhen(lastWatchedAt, options.now),
        score,
        dismissed,
        videoIds
      });
    }
    recommendations.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.uniqueVideos !== a.uniqueVideos) return b.uniqueVideos - a.uniqueVideos;
      if (b.lastWatchedAt !== a.lastWatchedAt) return b.lastWatchedAt - a.lastWatchedAt;
      return a.channelName.localeCompare(b.channelName);
    });
    return recommendations;
  }

  // src/features/sub-recommendations/view-model.ts
  function buildRecommendationRows(input) {
    return recommendChannels({
      entries: input.entries,
      subscribedIds: input.subscribedIds,
      dismissedIds: input.dismissedIds,
      now: input.now,
      windowDays: input.settings.windowDays,
      minUniqueVideos: input.settings.minRecentVideos,
      halfLifeDays: input.settings.halfLifeDays,
      includeDismissed: input.includeDismissed
    }).map((row) => ({
      ...row,
      url: channelUrl(row.channelId),
      scoreLabel: row.score.toFixed(1)
    }));
  }
  function discoverSummary(count) {
    return count === 1 ? "1 channel to subscribe to" : `${count} channels to subscribe to`;
  }

  // src/features/sub-recommendations/tool.ts
  var subRecommendationsTool = {
    id: "sub-recommendations",
    label: "Discover",
    hint: "Channels you watch but do not subscribe to",
    mount(container, host) {
      const selected = /* @__PURE__ */ new Set();
      const subscribing = /* @__PURE__ */ new Set();
      let includeDismissed = false;
      let timer = 0;
      let listKey = "";
      const rows = () => {
        const snap = host.scan.snapshot();
        return buildRecommendationRows({
          entries: snap.history,
          subscribedIds: snap.subscribedIds,
          dismissedIds: host.marks.dismissed,
          settings: host.getSettings(),
          now: Date.now(),
          includeDismissed
        });
      };
      const root = el("div", { class: "ytman-tool" });
      const scanHost = el("div");
      const note = el("p", { class: "ytman-note" });
      const minVideos = el("input", { type: "number", inputmode: "numeric", min: "1", max: "20" });
      const halfLife = el("input", { type: "number", inputmode: "numeric", min: "1", max: "365" });
      const dismissedToggle = el("button", { type: "button", class: "ytman-chip" });
      const summary = el("p");
      const selectAll = el("button", { type: "button", class: "ytman-btn" });
      const list = el("div", { class: "ytman-list" });
      const subscribe = el("button", { type: "button", class: "ytman-btn ytman-btn-primary" });
      minVideos.addEventListener("change", () => host.updateSettings({ minRecentVideos: Number(minVideos.value) }));
      halfLife.addEventListener("change", () => host.updateSettings({ halfLifeDays: Number(halfLife.value) }));
      dismissedToggle.addEventListener("click", () => {
        includeDismissed = !includeDismissed;
        refresh();
      });
      selectAll.addEventListener("click", () => {
        const visibleIds = rows().filter((row) => !row.dismissed).map((row) => row.channelId);
        const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));
        if (allSelected) for (const id of visibleIds) selected.delete(id);
        else for (const id of visibleIds) selected.add(id);
        refresh();
      });
      subscribe.addEventListener("click", () => void subscribeSelected(rows()));
      root.append(
        scanHost,
        note,
        el("div", { class: "ytman-controls" }, [
          el("label", { class: "ytman-field" }, ["Minimum recent videos", minVideos]),
          el("label", { class: "ytman-field" }, ["Half-life (days)", halfLife]),
          dismissedToggle
        ]),
        el("div", { class: "ytman-list-head" }, [summary, selectAll]),
        list,
        el("div", { class: "ytman-actions" }, [subscribe])
      );
      function discoverListKey(data) {
        const settings = host.getSettings();
        const lines = [
          "discover",
          includeDismissed ? "1" : "0",
          String(settings.minRecentVideos),
          String(settings.halfLifeDays),
          String(settings.windowDays),
          host.isBulkRunning() ? "1" : "0",
          String(data.length)
        ];
        if (!data.length) {
          lines.push(host.scan.snapshot().coverage.scannedCount ? "scanned" : "none");
          return lines.join("\n");
        }
        for (const row of data) {
          lines.push(
            [
              row.channelId,
              row.channelName,
              String(row.uniqueVideos),
              String(row.lastWatchedAt),
              row.dismissed ? "1" : "0",
              selected.has(row.channelId) ? "1" : "0",
              subscribing.has(row.channelId) ? "1" : "0",
              row.avatarUrl ?? ""
            ].join("|")
          );
        }
        return lines.join("\n");
      }
      function refresh() {
        const settings = host.getSettings();
        const data = rows();
        renderScanPanel(host, scanHost);
        note.textContent = `Recommendations use watches from the last ${settings.windowDays} days. A watch today counts fully; a watch one half-life (${settings.halfLifeDays} days) ago counts half as much. Watches outside the window are ignored, so a channel you binged years ago does not rise to the top.`;
        if (document.activeElement !== minVideos) minVideos.value = String(settings.minRecentVideos);
        if (document.activeElement !== halfLife) halfLife.value = String(settings.halfLifeDays);
        dismissedToggle.textContent = includeDismissed ? "Showing dismissed" : "Show dismissed";
        dismissedToggle.className = includeDismissed ? "ytman-chip is-on" : "ytman-chip";
        dismissedToggle.setAttribute("aria-pressed", includeDismissed ? "true" : "false");
        const visibleIds = data.filter((row) => !row.dismissed).map((row) => row.channelId);
        const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));
        summary.textContent = `${data.length} channels \xB7 ${selected.size} selected`;
        selectAll.textContent = allSelected ? "Clear selection" : "Select all";
        selectAll.disabled = visibleIds.length === 0;
        subscribe.textContent = `Subscribe selected (${selected.size})`;
        subscribe.disabled = selected.size === 0 || host.isBulkRunning();
        const key = discoverListKey(data);
        if (key !== listKey) {
          listKey = key;
          const nodes = data.length ? data.map(renderRow) : [emptyState()];
          replaceChildrenPreservingScroll(list, nodes);
        }
      }
      function emptyState() {
        const snap = host.scan.snapshot();
        return el("div", { class: "ytman-empty" }, [
          el("h3", {}, ["No recommendations yet"]),
          el("p", {}, [
            snap.coverage.scannedCount ? "Nothing in this window cleared the minimum. Try a longer window or a lower minimum." : "Scan watch history first. Channels you already subscribe to are left out."
          ])
        ]);
      }
      function renderRow(row) {
        const checkbox = el("input", { type: "checkbox", "aria-label": `Select ${row.channelName}` });
        checkbox.checked = selected.has(row.channelId);
        checkbox.disabled = row.dismissed;
        checkbox.addEventListener("change", () => {
          if (checkbox.checked) selected.add(row.channelId);
          else selected.delete(row.channelId);
          refresh();
        });
        const link = el("a", { class: "ytman-name", href: row.url, target: "_blank", rel: "noopener noreferrer" }, [row.channelName]);
        const pending = subscribing.has(row.channelId);
        const subscribeOneButton = el("button", { type: "button", class: "ytman-btn ytman-btn-primary" }, [pending ? "Subscribing\u2026" : "Subscribe"]);
        subscribeOneButton.disabled = host.isBulkRunning() || pending;
        subscribeOneButton.addEventListener("click", () => void subscribeOne(row, subscribeOneButton));
        const dismiss = el("button", { type: "button", class: "ytman-btn" }, [row.dismissed ? "Restore" : "Dismiss"]);
        dismiss.addEventListener("click", () => {
          selected.delete(row.channelId);
          if (row.dismissed) void host.marks.restore(row.channelId);
          else {
            void host.marks.dismiss(row.channelId);
            host.notify(`Dismissed ${row.channelName}`, {
              label: "Undo",
              run: () => void host.marks.restore(row.channelId)
            });
          }
        });
        return el("article", { class: "ytman-row" }, [
          el("div", { class: "ytman-row-head" }, [
            el("label", { class: "ytman-check" }, [checkbox]),
            el("div", { class: "ytman-identity" }, [
              avatar(row.avatarUrl, row.channelName, "ytman-avatar"),
              el("div", { class: "ytman-row-text" }, [
                link,
                el("div", { class: "ytman-breakdown" }, [`${row.uniqueVideos} recent videos \xB7 last watched ${row.lastWatchedLabel}`]),
                el("div", { class: "ytman-meta" }, [`Recency score ${row.scoreLabel}`])
              ])
            ]),
            el("div", { class: "ytman-row-buttons" }, [subscribeOneButton, dismiss])
          ])
        ]);
      }
      async function subscribeOne(row, button) {
        if (subscribing.has(row.channelId) || host.isBulkRunning()) return;
        subscribing.add(row.channelId);
        button.disabled = true;
        button.textContent = "Subscribing\u2026";
        try {
          await host.session.subscribe(row.channelId);
          await host.scan.noteSubscribed(row.channelId, row.channelName, row.avatarUrl);
          selected.delete(row.channelId);
          host.notify(`Subscribed to ${row.channelName}`);
        } catch (error) {
          host.notify(error instanceof Error ? error.message : "Could not subscribe");
        } finally {
          subscribing.delete(row.channelId);
          refresh();
        }
      }
      async function subscribeSelected(data) {
        const chosen = data.filter((row) => selected.has(row.channelId) && !row.dismissed);
        if (!chosen.length) return;
        const confirmed = await host.confirm({
          title: `Subscribe to ${chosen.length} ${chosen.length === 1 ? "channel" : "channels"}?`,
          description: "ytman subscribes through your signed-in YouTube session, one channel at a time.",
          items: chosen.map((row) => row.channelName),
          confirmLabel: `Subscribe to ${chosen.length}`
        });
        if (!confirmed) return;
        host.setBulkRunning(true);
        refresh();
        const dialog = host.progress("Subscribing");
        const queue = new BulkQueue(chosen, {
          delayMs: host.getSettings().bulkDelayMs,
          worker: async (row) => {
            await host.session.subscribe(row.channelId);
            await host.scan.noteSubscribed(row.channelId, row.channelName, row.avatarUrl);
            selected.delete(row.channelId);
          },
          onProgress: (event) => {
            dialog.setStatus(`${event.index + 1} of ${event.total}: ${event.item.channelName}`);
            dialog.log(`${event.ok ? "Subscribed" : "Failed"}: ${event.item.channelName}${event.error ? ` \u2014 ${event.error}` : ""}`, event.ok);
          }
        });
        dialog.onStop(() => queue.stop());
        try {
          const results = await queue.run();
          const failed = results.filter((result) => !result.ok).length;
          dialog.setStatus(`Finished. ${results.length - failed} subscribed, ${failed} failed.`);
        } finally {
          dialog.finish();
          host.setBulkRunning(false);
          refresh();
        }
      }
      const schedule = () => {
        window.clearTimeout(timer);
        timer = window.setTimeout(refresh, 200);
      };
      const onRender = () => refresh();
      container.addEventListener("ytman-render", onRender);
      const unsubScan = host.scan.subscribe(schedule);
      const unsubMarks = host.marks.subscribe(refresh);
      clear(container);
      container.append(root);
      refresh();
      return () => {
        window.clearTimeout(timer);
        container.removeEventListener("ytman-render", onRender);
        unsubScan();
        unsubMarks();
      };
    }
  };

  // src/features/tools.ts
  var tools = [subCleanerTool, subRecommendationsTool];

  // src/version.ts
  var YTMAN_VERSION = "0.2.2";

  // src/app/scan-service.ts
  var ScanAborted = class extends Error {
    constructor() {
      super("Scan cancelled");
      this.name = "ScanAborted";
    }
  };
  function initialCheckpoint(now) {
    return { phase: "subs", historyScanned: 0, uploadIndex: 0, updatedAt: now };
  }
  var ScanService = class {
    constructor(deps) {
      this.deps = deps;
      this.now = deps.now ?? Date.now;
      this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
      this.coverage = emptyCoverage(this.now());
      this.checkpoint = initialCheckpoint(this.now());
    }
    status = "idle";
    channels = [];
    videos = /* @__PURE__ */ new Map();
    history = [];
    watchedIds = /* @__PURE__ */ new Set();
    coverage;
    checkpoint;
    error;
    pauseRequested = false;
    abortRequested = false;
    /** User asked to rescan uploads even when the cache is still inside its TTL. */
    forceUploads = false;
    resumeResolvers = [];
    runPromise = null;
    /** Channels unsubscribed while this service is alive. A later scan page must not resurrect them. */
    unsubscribedIds = /* @__PURE__ */ new Set();
    listeners = /* @__PURE__ */ new Set();
    now;
    sleep;
    subscribe(listener) {
      this.listeners.add(listener);
      return () => this.listeners.delete(listener);
    }
    emit() {
      for (const listener of [...this.listeners]) listener();
    }
    isActive() {
      return this.runPromise != null;
    }
    snapshot() {
      const activeChannels = this.channels.filter((channel) => !channel.unsubscribedAt);
      let uploadErrors = 0;
      for (const entry of this.videos.values()) if (entry.error) uploadErrors += 1;
      return {
        status: this.status,
        phase: this.checkpoint.phase,
        channels: this.channels,
        videos: this.videos,
        history: this.history,
        watchedIds: this.watchedIds,
        coverage: this.coverage,
        error: this.error,
        subscribedIds: new Set(activeChannels.map((channel) => channel.channelId)),
        progress: {
          subsFound: this.channels.filter((channel) => channel.source === "subscriptions" && !channel.unsubscribedAt).length,
          historyScanned: this.checkpoint.historyScanned,
          uploadsDone: Math.min(this.checkpoint.uploadIndex, activeChannels.length),
          uploadsTotal: activeChannels.filter((channel) => channel.source === "subscriptions").length,
          uploadErrors
        }
      };
    }
    async hydrate() {
      const [channels, videos, history, checkpoint, flags] = await Promise.all([
        this.deps.repo.getChannels(),
        this.deps.repo.getAllVideos(),
        this.deps.repo.getHistoryEntries(),
        this.deps.repo.getCheckpoint(),
        this.deps.repo.getCoverageFlags()
      ]);
      this.channels = channels;
      this.videos = new Map(videos.map((entry) => [entry.channelId, entry]));
      this.history = history;
      this.rebuildWatched();
      this.checkpoint = checkpoint ?? initialCheckpoint(this.now());
      this.coverage = computeCoverage(
        this.history,
        flags ?? { exhausted: false, historyPaused: false, scannedCount: this.checkpoint.historyScanned, updatedAt: this.now() },
        this.now()
      );
      if (this.checkpoint.phase === "done" && channels.length) this.status = "done";
      this.emit();
      void this.enrichMissingNames();
    }
    pause() {
      if (!this.isActive()) return;
      this.pauseRequested = true;
      this.status = "paused";
      this.emit();
    }
    resume() {
      this.pauseRequested = false;
      if (this.status === "paused" && this.isActive()) this.status = "running";
      const waiting = this.resumeResolvers;
      this.resumeResolvers = [];
      for (const resolve of waiting) resolve();
      this.emit();
    }
    async cancel() {
      if (!this.isActive()) return;
      this.abortRequested = true;
      this.resume();
      await this.runPromise?.catch(() => void 0);
      this.abortRequested = false;
    }
    start(mode) {
      if (this.runPromise) return this.runPromise;
      this.pauseRequested = false;
      this.abortRequested = false;
      this.runPromise = this.run(mode).finally(() => {
        this.runPromise = null;
      });
      return this.runPromise;
    }
    async restart() {
      this.forceUploads = false;
      await this.cancel();
      return this.start("fresh");
    }
    needsDeeperHistory() {
      const settings = this.deps.getSettings();
      return historyNeedsExtend(this.coverage, this.now(), settings.windowDays, settings.historyScanLimit);
    }
    /**
     * Scan, resume, or extend. Widening the time window continues watch history
     * from the saved continuation and does not clear subscriptions or history.
     */
    async scanForWindow() {
      if (this.isActive()) return;
      const started = this.channels.length > 0 || this.checkpoint.phase !== "subs" || this.checkpoint.historyScanned > 0;
      if (this.checkpoint.phase !== "done" && started) return this.start("resume");
      if (this.needsDeeperHistory()) {
        await this.armHistoryExtend();
        return this.start("resume");
      }
      if (this.checkpoint.phase === "done") {
        this.forceUploads = true;
        this.checkpoint.phase = "subs";
        this.checkpoint.subContinuation = void 0;
        this.checkpoint.uploadIndex = 0;
        this.checkpoint.updatedAt = this.now();
        await this.deps.repo.saveCheckpoint(this.checkpoint);
        return this.start("resume");
      }
      return this.start("fresh");
    }
    async continueHistory() {
      if (this.isActive() || !this.needsDeeperHistory()) return;
      await this.armHistoryExtend();
      return this.start("resume");
    }
    async armHistoryExtend() {
      this.checkpoint.phase = "history";
      this.checkpoint.historyContinuation = this.coverage.continuation;
      this.checkpoint.historyScanned = this.coverage.scannedCount;
      this.checkpoint.uploadIndex = 0;
      this.checkpoint.updatedAt = this.now();
      await this.deps.repo.saveCheckpoint(this.checkpoint);
    }
    async noteUnsubscribed(channelId, at) {
      this.unsubscribedIds.add(channelId);
      const channel = this.channels.find((item) => item.channelId === channelId);
      if (channel) channel.unsubscribedAt = at;
      await this.deps.repo.markUnsubscribed(channelId, at);
      this.emit();
    }
    async noteSubscribed(channelId, name, avatarUrl) {
      this.unsubscribedIds.delete(channelId);
      const existing = this.channels.find((channel) => channel.channelId === channelId);
      if (existing) {
        existing.unsubscribedAt = void 0;
        existing.name = name || existing.name;
        if (avatarUrl) existing.avatarUrl = avatarUrl;
        await this.deps.repo.saveChannels([existing]);
      } else {
        const record = {
          channelId,
          name: name || channelId,
          avatarUrl,
          fetchedAt: this.now(),
          source: "manual"
        };
        this.channels.push(record);
        await this.deps.repo.saveChannels([record]);
      }
      this.emit();
    }
    rebuildWatched() {
      this.watchedIds = new Set(indexHistory(this.history).keys());
    }
    delay() {
      return this.deps.getSettings().requestDelayMs;
    }
    async gate() {
      if (this.abortRequested) throw new ScanAborted();
      while (this.pauseRequested && !this.abortRequested) {
        this.status = "paused";
        this.emit();
        await new Promise((resolve) => this.resumeResolvers.push(resolve));
      }
      if (this.abortRequested) throw new ScanAborted();
    }
    async pace() {
      await this.sleep(this.delay());
    }
    async run(mode) {
      this.status = "running";
      this.error = void 0;
      this.emit();
      try {
        if (mode === "fresh") {
          await this.deps.repo.clearScanData();
          this.channels = [];
          this.videos = /* @__PURE__ */ new Map();
          this.history = [];
          this.watchedIds = /* @__PURE__ */ new Set();
          this.checkpoint = initialCheckpoint(this.now());
          this.coverage = emptyCoverage(this.now());
          await this.deps.repo.saveCheckpoint(this.checkpoint);
        } else {
          this.checkpoint = await this.deps.repo.getCheckpoint() ?? this.checkpoint;
        }
        if (this.checkpoint.phase === "subs") await this.scanSubs();
        if (this.checkpoint.phase === "subs") this.checkpoint.phase = "history";
        if (this.checkpoint.phase === "history") await this.scanHistory();
        if (this.checkpoint.phase === "history") this.checkpoint.phase = "uploads";
        if (this.checkpoint.phase === "uploads") await this.scanUploads();
        this.checkpoint.phase = "done";
        this.checkpoint.updatedAt = this.now();
        await this.deps.repo.saveCheckpoint(this.checkpoint);
        this.status = "done";
      } catch (error) {
        if (error instanceof ScanAborted) {
          this.status = "idle";
        } else {
          this.status = "error";
          this.error = error instanceof Error ? error.message : String(error);
          this.checkpoint.updatedAt = this.now();
          await this.deps.repo.saveCheckpoint(this.checkpoint);
        }
      }
      this.emit();
    }
    droppedDuringScan(channelId) {
      if (this.unsubscribedIds.has(channelId)) return true;
      return Boolean(this.channels.find((channel) => channel.channelId === channelId)?.unsubscribedAt);
    }
    mergeChannel(incoming) {
      const index = this.channels.findIndex((channel) => channel.channelId === incoming.channelId);
      if (this.unsubscribedIds.has(incoming.channelId)) {
        if (index === -1) return;
        const existing2 = this.channels[index];
        if (incoming.name) existing2.name = incoming.name;
        if (incoming.avatarUrl) existing2.avatarUrl = incoming.avatarUrl;
        if (incoming.unsubscribeParams) existing2.unsubscribeParams = incoming.unsubscribeParams;
        if (!existing2.unsubscribedAt) existing2.unsubscribedAt = this.now();
        return;
      }
      if (index === -1) {
        this.channels.push(incoming);
        return;
      }
      const existing = this.channels[index];
      this.channels[index] = {
        ...existing,
        ...incoming,
        name: incoming.name || existing.name,
        avatarUrl: incoming.avatarUrl || existing.avatarUrl,
        source: "subscriptions",
        unsubscribedAt: void 0,
        fetchedAt: incoming.fetchedAt
      };
    }
    async scanSubs() {
      const seenTokens = /* @__PURE__ */ new Set();
      let pages = 0;
      let continuation = this.checkpoint.subContinuation;
      while (pages < 400) {
        await this.gate();
        const page = await this.deps.session.subscriptionPage(continuation);
        const now = this.now();
        const records = page.channels.map((channel) => toChannelRecord(channel, now));
        for (const record of records) this.mergeChannel(record);
        if (records.length) await this.deps.repo.saveChannels(this.channels.filter((channel) => records.some((record) => record.channelId === channel.channelId)));
        continuation = page.continuation;
        this.checkpoint.subContinuation = continuation;
        this.checkpoint.phase = "subs";
        this.checkpoint.updatedAt = now;
        await this.deps.repo.saveCheckpoint(this.checkpoint);
        this.emit();
        if (!continuation || seenTokens.has(continuation)) break;
        seenTokens.add(continuation);
        pages += 1;
        await this.pace();
      }
    }
    async enrichMissingNames() {
      const lookup = this.deps.session.channelTitle;
      if (!lookup) return;
      const needs = this.history.some((entry) => entry.channelId && missingChannelName(entry.channelName, entry.channelId));
      if (!needs) return;
      const enriched = await enrichHistoryNames(this.history, (channelId) => lookup(channelId));
      const updates = enriched.filter((entry, index) => entry.channelName !== this.history[index]?.channelName);
      if (!updates.length) return;
      await this.deps.repo.saveHistoryEntries(updates);
      this.history = enriched;
      this.emit();
    }
    async refreshCoverage(flags) {
      await this.deps.repo.saveCoverageFlags(flags);
      this.coverage = computeCoverage(this.history, flags, this.now());
    }
    historyCutoff() {
      return windowCutoffMs(this.now(), this.deps.getSettings().windowDays);
    }
    reachedHistoryWindow() {
      const oldest = this.coverage.oldestWatchedAt;
      if (oldest == null) return false;
      return oldest <= this.historyCutoff();
    }
    async scanHistory() {
      if (!this.checkpoint.historyContinuation && this.checkpoint.historyScanned > 0) return;
      const seenTokens = /* @__PURE__ */ new Set();
      let continuation = this.checkpoint.historyContinuation;
      let pages = 0;
      let historyPaused = false;
      while (pages < 2e3 && this.checkpoint.historyScanned < this.deps.getSettings().historyScanLimit) {
        if (this.reachedHistoryWindow()) break;
        await this.gate();
        const page = await this.deps.session.historyPage(continuation);
        if (page.entries.length) {
          await this.deps.repo.saveHistoryEntries(page.entries);
          const indexed = indexHistory([...this.history, ...page.entries]);
          this.history = [...indexed.values()];
          this.rebuildWatched();
        }
        this.checkpoint.historyScanned += page.entries.length;
        continuation = page.continuation;
        this.checkpoint.historyContinuation = continuation;
        historyPaused = page.historyPaused;
        const exhausted = (!continuation || page.entries.length === 0) && !historyPaused;
        const flags = {
          exhausted,
          historyPaused,
          scannedCount: this.checkpoint.historyScanned,
          updatedAt: this.now(),
          continuation
        };
        await this.refreshCoverage(flags);
        this.checkpoint.updatedAt = this.now();
        await this.deps.repo.saveCheckpoint(this.checkpoint);
        this.emit();
        if (historyPaused || exhausted || this.reachedHistoryWindow()) break;
        if (continuation && seenTokens.has(continuation)) break;
        if (continuation) seenTokens.add(continuation);
        pages += 1;
        await this.pace();
      }
      await this.enrichMissingNames();
      if (!historyPaused && !this.coverage.exhausted && this.checkpoint.historyScanned >= this.deps.getSettings().historyScanLimit) {
        const flags = await this.deps.repo.getCoverageFlags() ?? {
          exhausted: false,
          historyPaused: false,
          scannedCount: this.checkpoint.historyScanned,
          updatedAt: this.now(),
          continuation
        };
        flags.scannedCount = this.checkpoint.historyScanned;
        flags.continuation = continuation;
        flags.exhausted = false;
        await this.refreshCoverage(flags);
      }
    }
    uploadCutoff() {
      const settings = this.deps.getSettings();
      return uploadScanCutoff(this.now(), settings.windowDays, this.coverage, settings.historyScanLimit);
    }
    async fetchUploads(channelId, seed) {
      const cutoff = this.uploadCutoff();
      const cap = this.deps.getSettings().uploadSafetyCap;
      const videos = seed ? [...seed.videos] : [];
      const seen = new Set(videos.map((video) => video.videoId));
      let continuation = seed?.continuation;
      let pages = 0;
      const passedCutoff = () => videos.some((video) => video.publishedAt != null && video.publishedAt < cutoff);
      if (passedCutoff() || videos.length >= cap) {
        return { videos, complete: !continuation, continuation };
      }
      while (pages < 40 && videos.length < cap) {
        await this.gate();
        const page = await this.deps.session.uploadsPage(channelId, continuation);
        for (const video of page.videos) {
          if (seen.has(video.videoId)) continue;
          seen.add(video.videoId);
          videos.push(video);
        }
        pages += 1;
        const ended = !page.continuation || page.videos.length === 0;
        if (ended || passedCutoff() || videos.length >= cap) {
          return { videos, complete: ended, continuation: ended ? void 0 : page.continuation };
        }
        continuation = page.continuation;
        await this.pace();
      }
      return { videos, complete: false, continuation };
    }
    async scanUploads() {
      const force = this.forceUploads;
      this.forceUploads = false;
      const ids = this.channels.filter((channel) => channel.source === "subscriptions" && !channel.unsubscribedAt).map((channel) => channel.channelId);
      let index = this.checkpoint.uploadIndex;
      const settings = () => this.deps.getSettings();
      while (index < ids.length) {
        await this.gate();
        const channel = this.channels.find((item) => item.channelId === ids[index]);
        if (!channel || channel.unsubscribedAt || this.unsubscribedIds.has(ids[index])) {
          index += 1;
          this.checkpoint.uploadIndex = index;
          continue;
        }
        const cached = this.videos.get(channel.channelId);
        const cutoff = this.uploadCutoff();
        const fresh = !force && cached && cacheCoversCutoff(cached, cutoff, settings().uploadSafetyCap, this.now(), UPLOAD_CACHE_TTL_MS);
        if (!fresh) {
          const keepSeed = !force && Boolean(cached && !cached.error && cached.continuation && this.now() - cached.fetchedAt < UPLOAD_CACHE_TTL_MS);
          try {
            const result = await this.fetchUploads(channel.channelId, keepSeed ? cached : void 0);
            if (!this.droppedDuringScan(channel.channelId)) {
              const entry = {
                channelId: channel.channelId,
                videos: result.videos,
                fetchedAt: this.now(),
                complete: result.complete,
                continuation: result.continuation
              };
              this.videos.set(channel.channelId, entry);
              await this.deps.repo.saveVideos(entry);
            }
          } catch (error) {
            if (!this.droppedDuringScan(channel.channelId)) {
              const entry = {
                channelId: channel.channelId,
                videos: cached?.videos ?? [],
                fetchedAt: this.now(),
                complete: false,
                error: error instanceof Error ? error.message : String(error)
              };
              this.videos.set(channel.channelId, entry);
              await this.deps.repo.saveVideos(entry);
            }
          }
          await this.pace();
        }
        index += 1;
        this.checkpoint.uploadIndex = index;
        this.checkpoint.phase = "uploads";
        this.checkpoint.updatedAt = this.now();
        if (index % 3 === 0 || index === ids.length) await this.deps.repo.saveCheckpoint(this.checkpoint);
        this.emit();
      }
      const failed = [...this.videos.values()].filter((entry) => entry.error && !this.droppedDuringScan(entry.channelId)).map((entry) => entry.channelId);
      for (const channelId of failed) {
        if (this.droppedDuringScan(channelId)) continue;
        await this.gate();
        try {
          const result = await this.fetchUploads(channelId);
          if (this.droppedDuringScan(channelId)) continue;
          const entry = {
            channelId,
            videos: result.videos,
            fetchedAt: this.now(),
            complete: result.complete,
            continuation: result.continuation
          };
          this.videos.set(channelId, entry);
          await this.deps.repo.saveVideos(entry);
        } catch (error) {
          if (this.droppedDuringScan(channelId)) continue;
          const existing = this.videos.get(channelId);
          if (existing) existing.error = error instanceof Error ? error.message : String(error);
        }
        await this.pace();
        this.emit();
      }
    }
  };

  // src/app/user-marks.ts
  var UserMarks = class {
    constructor(repo) {
      this.repo = repo;
    }
    whitelist = /* @__PURE__ */ new Set();
    dismissed = /* @__PURE__ */ new Set();
    wouldWatch = /* @__PURE__ */ new Set();
    listeners = /* @__PURE__ */ new Set();
    subscribe(listener) {
      this.listeners.add(listener);
      return () => this.listeners.delete(listener);
    }
    emit() {
      for (const listener of [...this.listeners]) listener();
    }
    async hydrate() {
      const [whitelist, dismissed, wouldWatch] = await Promise.all([
        this.repo.getIdSet("whitelist"),
        this.repo.getIdSet("dismissed"),
        this.repo.getIdSet("wouldWatch")
      ]);
      this.whitelist = new Set(whitelist);
      this.dismissed = new Set(dismissed);
      this.wouldWatch = new Set(wouldWatch);
    }
    async toggle(set, name, id) {
      if (set.has(id)) set.delete(id);
      else set.add(id);
      await this.repo.setIdSet(name, [...set]);
      this.emit();
      return set.has(id);
    }
    toggleWhitelist(channelId) {
      return this.toggle(this.whitelist, "whitelist", channelId);
    }
    toggleWouldWatch(videoId) {
      return this.toggle(this.wouldWatch, "wouldWatch", videoId);
    }
    async dismiss(channelId) {
      this.dismissed.add(channelId);
      await this.repo.setIdSet("dismissed", [...this.dismissed]);
      this.emit();
    }
    async restore(channelId) {
      this.dismissed.delete(channelId);
      await this.repo.setIdSet("dismissed", [...this.dismissed]);
      this.emit();
    }
  };

  // src/ui/modal.ts
  function confirmDialog(parent, options) {
    return new Promise((resolve) => {
      const backdrop = el("div", { class: "ytman-backdrop" });
      const dialog = el("div", { class: "ytman-modal", role: "dialog", "aria-modal": "true", "aria-label": options.title });
      const items = options.items ?? [];
      const list = el("ul", { class: "ytman-modal-list" });
      for (const item of items) list.append(el("li", {}, [item]));
      const cancel = el("button", { type: "button", class: "ytman-btn" }, ["Cancel"]);
      const confirm = el("button", { type: "button", class: options.danger ? "ytman-btn ytman-btn-danger" : "ytman-btn ytman-btn-primary" }, [
        options.confirmLabel
      ]);
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        backdrop.remove();
        resolve(value);
      };
      cancel.addEventListener("click", () => finish(false));
      confirm.addEventListener("click", () => finish(true));
      dialog.addEventListener("keydown", (event) => {
        if (event.key === "Escape") finish(false);
      });
      dialog.append(
        el("h2", {}, [options.title]),
        el("p", {}, [options.description]),
        list,
        el("div", { class: "ytman-modal-actions" }, [cancel, confirm])
      );
      backdrop.append(dialog);
      parent.append(backdrop);
      cancel.focus();
    });
  }
  function openProgress(parent, title) {
    const backdrop = el("div", { class: "ytman-backdrop" });
    const dialog = el("div", { class: "ytman-modal", role: "dialog", "aria-modal": "true", "aria-label": title });
    const status = el("p", { class: "ytman-progress-status" }, ["Starting\u2026"]);
    const log = el("ol", { class: "ytman-log" });
    const stop = el("button", { type: "button", class: "ytman-btn ytman-btn-danger" }, ["Stop"]);
    const actions = el("div", { class: "ytman-modal-actions" }, [stop]);
    let stopCallback = () => {
    };
    stop.addEventListener("click", () => {
      if (stop.textContent === "Close") {
        backdrop.remove();
        return;
      }
      stop.disabled = true;
      stop.textContent = "Stopping\u2026";
      stopCallback();
    });
    dialog.append(el("h2", {}, [title]), status, log, actions);
    backdrop.append(dialog);
    parent.append(backdrop);
    return {
      setStatus(text) {
        status.textContent = text;
      },
      log(line, ok) {
        const item = el("li", { class: ok ? "ok" : "bad" }, [line]);
        log.append(item);
        while (log.childElementCount > 80) log.firstElementChild?.remove();
        log.scrollTop = log.scrollHeight;
      },
      finish() {
        stop.disabled = false;
        stop.textContent = "Close";
        stop.className = "ytman-btn";
      },
      addAction(label, onClick) {
        const button = el("button", { type: "button", class: "ytman-btn" }, [label]);
        button.addEventListener("click", onClick);
        actions.prepend(button);
      },
      onStop(callback) {
        stopCallback = callback;
      }
    };
  }

  // src/ui/styles.ts
  var YTMAN_CSS = `
#ytman-launcher {
  position: fixed;
  right: 16px;
  z-index: 2147483646;
  bottom: 24px;
  min-height: 44px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid #3ddc97;
  background: #10221c;
  color: #f3f6f4;
  font: 700 14px/1 system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
  cursor: pointer;
  box-shadow: 0 8px 24px rgba(0,0,0,.35);
  touch-action: manipulation;
}
#ytman-launcher.is-mobile { bottom: 76px; }
#ytman-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147483646;
  background: #0f1210;
  color: #f3f6f4;
  display: flex;
  max-width: 100vw;
  overflow: hidden;
  overflow-x: hidden;
}
.ytman-page {
  min-height: 100vh;
  min-height: 100dvh;
  background: #0f1210;
  color: #f3f6f4;
}
.ytman-app, .ytman-app * { box-sizing: border-box; }
.ytman-app {
  --bg: #0f1210;
  --surface: #171c19;
  --surface-2: #222a26;
  --line: #314038;
  --text: #f3f6f4;
  --muted: #a8b5ae;
  --accent: #3ddc97;
  --accent-ink: #06281a;
  --danger: #ff6b6b;
  --watched: #9dc1ff;
  --would: #f5c451;
  --skip: #ff8b7b;
  --unknown: #8aa099;
  width: 100%;
  max-width: min(960px, 100%);
  margin: 0 auto;
  height: 100vh;
  height: 100dvh;
  display: flex;
  flex-direction: column;
  color-scheme: dark;
  font: 16px/1.4 system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
  padding: env(safe-area-inset-top) env(safe-area-inset-right) 0 env(safe-area-inset-left);
  overflow: hidden;
  overflow-x: hidden;
}
.ytman-app h2, .ytman-app h3, .ytman-app p { margin: 0; }
.ytman-header, .ytman-nav { display: flex; align-items: center; gap: 8px; padding: 10px 12px; }
.ytman-header { justify-content: space-between; flex-wrap: wrap; border-bottom: 1px solid var(--line); max-width: 100%; }
.ytman-brand { display: flex; flex-direction: column; min-width: 0; flex: 1 1 140px; font-weight: 800; letter-spacing: -0.03em; }
.ytman-brand span { font-weight: 500; color: var(--muted); margin-left: 0; font-size: 12px; line-height: 1.3; overflow-wrap: anywhere; }
.ytman-header-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; max-width: 100%; }
.ytman-mode { display: flex; flex-wrap: wrap; gap: 4px; }
.ytman-mode .ytman-tab { white-space: nowrap; padding: 0 10px; }
.ytman-nav { gap: 8px; overflow: auto; border-bottom: 1px solid var(--line); max-width: 100%; }
.ytman-nav[hidden], .ytman-actions[hidden] { display: none; }
.ytman-tab, .ytman-btn, .ytman-chip, .ytman-keep, .ytman-expand {
  min-height: 44px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text);
  padding: 0 14px;
  font: inherit;
  cursor: pointer;
  touch-action: manipulation;
}
.ytman-tab.is-on, .ytman-chip.is-on, .ytman-keep[aria-pressed="true"], .ytman-would[aria-pressed="true"] {
  background: var(--accent);
  color: var(--accent-ink);
  border-color: transparent;
  font-weight: 700;
}
.ytman-btn-primary { background: var(--accent); color: var(--accent-ink); border-color: transparent; font-weight: 700; }
.ytman-btn-danger { background: #3a1616; color: #ffd7d7; border-color: #6b2b2b; font-weight: 700; }
.ytman-btn:disabled, .ytman-chip:disabled { opacity: .45; cursor: not-allowed; }
.ytman-banner { margin: 8px 12px 0; padding: 10px 12px; border-radius: 12px; background: #3a3014; color: #ffe7a3; }
#ytman-tool { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.ytman-tool { display: flex; flex-direction: column; min-height: 0; flex: 1; }
.ytman-scan, .ytman-details, .ytman-note, .ytman-list-head, .ytman-block { padding: 8px 12px; }
.ytman-note, .ytman-muted, .ytman-meta { color: var(--muted); }
.ytman-note { font-size: 14px; }
.ytman-scan-status { font-weight: 650; }
.ytman-controls { display: flex; flex-wrap: wrap; gap: 10px 12px; }
.ytman-field { display: flex; flex-direction: column; gap: 4px; flex: 1 1 140px; min-width: min(100%, 140px); font-size: 13px; color: var(--muted); }
.ytman-field-wide { flex-basis: 100%; }
.ytman-field input, .ytman-field select, .ytman-app input[type="number"], .ytman-app input[type="search"] {
  width: 100%;
  min-height: 44px;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--text);
  padding: 0 10px;
  font: inherit;
}
.ytman-field input[type="range"] { padding: 0; background: transparent; border: 0; width: 100%; max-width: 100%; min-width: 0; }
.ytman-scan-compact { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; max-width: 100%; }
.ytman-scan-compact .ytman-scan-status { flex: 1 1 160px; min-width: 0; overflow-wrap: anywhere; }
.ytman-scan-compact .ytman-btn { flex: 0 0 auto; }
.ytman-sliders { display: flex; flex-direction: column; gap: 10px; padding: 4px 12px 8px; max-width: 100%; min-width: 0; }
.ytman-sliders label { display: flex; flex-direction: column; gap: 2px; min-width: 0; max-width: 100%; color: var(--muted); font-size: 13px; }
.ytman-sliders strong { color: var(--text); font-size: 15px; font-weight: 700; overflow-wrap: anywhere; }
.ytman-sliders input[type="range"] { width: 100%; max-width: 100%; min-width: 0; min-height: 44px; margin: 0; accent-color: var(--accent); }
.ytman-live { color: var(--text); font-size: 16px; font-weight: 800; margin: 2px 0 0; overflow-wrap: anywhere; }
.ytman-sections { display: flex; flex-wrap: wrap; gap: 8px; padding: 0 12px 8px; max-width: 100%; }
.ytman-sections .ytman-tab { flex: 1 1 140px; max-width: 100%; white-space: normal; text-align: center; line-height: 1.2; min-height: 44px; padding: 8px 10px; }
.ytman-simple, .ytman-tool, #ytman-tool { min-width: 0; max-width: 100%; }
.ytman-chips { display: flex; flex-wrap: wrap; gap: 8px; }
.ytman-list-head, .ytman-row-actions, .ytman-actions, .ytman-modal-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.ytman-list-head p { flex: 1; }
.ytman-list { flex: 1; overflow: auto; min-height: 0; min-width: 0; padding: 0 12px 12px; }
.ytman-actions {
  position: sticky;
  bottom: 0;
  padding: 10px 12px calc(10px + env(safe-area-inset-bottom));
  background: color-mix(in srgb, var(--bg) 92%, transparent);
  border-top: 1px solid var(--line);
}
.ytman-actions .ytman-btn { flex: 1 1 160px; }
.ytman-row {
  content-visibility: auto;
  contain-intrinsic-size: auto 108px;
  border: 1px solid var(--line);
  background: var(--surface);
  border-radius: 16px;
  margin-bottom: 10px;
  overflow: hidden;
  min-width: 0;
}
.ytman-row.is-suggested { box-shadow: inset 3px 0 0 var(--skip); }
.ytman-row.is-kept { box-shadow: inset 3px 0 0 var(--accent); }
.ytman-row-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px; min-width: 0; }
.ytman-identity { display: flex; align-items: center; gap: 8px; flex: 1 1 auto; min-width: 0; }
.ytman-row-buttons { flex: 1 1 100%; display: flex; flex-wrap: wrap; gap: 8px; min-width: 0; }
.ytman-row-buttons .ytman-btn, .ytman-row-buttons .ytman-keep, .ytman-row-buttons .ytman-expand { flex: 1 1 140px; }
.ytman-check { display: grid; place-items: center; width: 44px; height: 44px; flex: 0 0 auto; }
.ytman-check input { width: 22px; height: 22px; }
.ytman-avatar-wrap, .ytman-thumb-wrap { display: grid; }
.ytman-identity > .ytman-avatar-wrap { flex: 0 0 auto; }
.ytman-avatar, .ytman-avatar-fallback {
  width: 40px; height: 40px; border-radius: 50%; object-fit: cover; background: var(--surface-2);
  display: grid; place-items: center; font-weight: 700;
}
.ytman-row-text { flex: 1; min-width: 0; }
.ytman-name-line { display: flex; justify-content: space-between; gap: 8px; align-items: baseline; min-width: 0; }
.ytman-name { flex: 1; min-width: 0; color: var(--text); font-weight: 700; text-decoration: none; overflow-wrap: break-word; }
.ytman-name:hover { text-decoration: underline; }
.ytman-pct { font-variant-numeric: tabular-nums; font-weight: 800; }
.ytman-breakdown, .ytman-video-title, .ytman-meta { min-width: 0; overflow-wrap: break-word; }
.ytman-videos { display: flex; flex-direction: column; gap: 10px; padding: 0 12px 12px; }
.ytman-video { display: flex; gap: 10px; align-items: flex-start; }
.ytman-thumb, .ytman-thumb-fallback {
  width: 120px; height: 68px; border-radius: 8px; object-fit: cover; background: #000; display: grid; place-items: center;
}
.ytman-video-body { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 6px; }
.ytman-video-title { font-weight: 650; }
.ytman-video-meta { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; color: var(--muted); font-size: 13px; }
.ytman-badge { display: inline-flex; align-items: center; min-height: 28px; padding: 0 8px; border-radius: 999px; font-size: 12px; font-weight: 700; }
.ytman-badge-watched { background: #1c2c4a; color: var(--watched); }
.ytman-badge-would_watch { background: #3a3014; color: var(--would); }
.ytman-badge-skipped { background: #3a1c1c; color: var(--skip); }
.ytman-badge-unknown { background: #24302b; color: var(--unknown); }
.ytman-would { align-self: flex-start; }
.ytman-empty { padding: 24px 8px; }
.ytman-empty h3 { margin-bottom: 6px; }
.ytman-backdrop { position: fixed; inset: 0; z-index: 2147483647; background: rgba(0,0,0,.62); display: grid; place-items: center; padding: 12px; }
.ytman-modal {
  width: min(560px, 100%);
  max-height: min(100%, 100dvh);
  overflow: auto;
  background: var(--surface);
  color: var(--text);
  border-radius: 16px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ytman-modal-list, .ytman-log { max-height: 40vh; overflow: auto; margin: 0; padding-left: 18px; }
.ytman-log .ok { color: var(--accent); }
.ytman-log .bad { color: var(--danger); }
.ytman-toast {
  position: fixed; left: 12px; right: 12px; bottom: calc(16px + env(safe-area-inset-bottom));
  z-index: 2147483647; display: flex; gap: 8px; justify-content: space-between; align-items: center;
  background: var(--surface-2); border: 1px solid var(--line); border-radius: 12px; padding: 10px 12px;
}
.ytman-app :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
@media (max-width: 420px) {
  .ytman-video { flex-direction: column; }
  .ytman-thumb, .ytman-thumb-fallback { width: 100%; height: auto; aspect-ratio: 16 / 9; }
}
@media (max-width: 799px) {
  .ytman-row-head { display: flex; flex-wrap: wrap; }
  .ytman-identity { flex: 1 1 auto; min-width: 0; }
  .ytman-row-text { flex: 1; min-width: 0; }
  .ytman-row-buttons { flex: 1 1 100%; }
  .ytman-name, .ytman-breakdown, .ytman-meta { min-width: 0; }
}
@media (min-width: 800px) {
  .ytman-row-buttons { flex: 0 0 auto; flex-wrap: nowrap; }
}
@media (prefers-reduced-motion: reduce) {
  .ytman-app * { scroll-behavior: auto; }
}
`;
  function ensureStyles() {
    if (document.getElementById("ytman-styles")) return;
    const style = document.createElement("style");
    style.id = "ytman-styles";
    style.textContent = `/* ytman ${YTMAN_VERSION} */
${YTMAN_CSS}`;
    document.documentElement.append(style);
  }

  // src/ui/simple-dashboard.ts
  function mountSimpleDashboard(container, host) {
    let section = "unsubscribe";
    const selected = /* @__PURE__ */ new Set();
    const subscribing = /* @__PURE__ */ new Set();
    let timer = 0;
    let listKey = "";
    const root = el("div", { class: "ytman-tool ytman-simple" });
    const scanHost = el("div");
    const windowReadout = el("strong", { "data-ytman-window": "true" });
    const windowInput = slider("window", "Time window", MIN_WINDOW_DAYS, MAX_WINDOW_DAYS);
    const skipReadout = el("strong");
    const skipSummary = el("p", { class: "ytman-live", "data-ytman-count": "unsubscribe", "aria-live": "polite" });
    const skipInput = slider("skip", "Unsubscribe threshold", 0, 100);
    const discoverReadout = el("strong");
    const discoverSummaryEl = el("p", { class: "ytman-live", "data-ytman-count": "discover", "aria-live": "polite" });
    const discoverInput = slider("discover", "Discover threshold", 1, 20);
    const tabUnsub = el("button", { type: "button", class: "ytman-tab", role: "tab" });
    const tabSub = el("button", { type: "button", class: "ytman-tab", role: "tab" });
    const list = el("div", { class: "ytman-list" });
    const actions = el("div", { class: "ytman-actions" });
    root.append(
      scanHost,
      el("div", { class: "ytman-sliders" }, [
        el("label", {}, ["Time window", windowReadout, windowInput]),
        el("label", {}, ["Unsubscribe threshold", skipReadout, skipInput, skipSummary]),
        el("label", {}, ["Discover threshold", discoverReadout, discoverInput, discoverSummaryEl])
      ]),
      el("div", { class: "ytman-sections", role: "tablist", "aria-label": "Actions" }, [tabUnsub, tabSub]),
      list,
      actions
    );
    windowInput.addEventListener("input", () => {
      windowReadout.textContent = formatWindowLabel(Number(windowInput.value), Date.now());
      host.updateSettings({ windowDays: Number(windowInput.value) });
    });
    skipInput.addEventListener("input", () => {
      skipReadout.textContent = `${skipInput.value}%`;
      host.updateSettings({ minSkipPercent: Number(skipInput.value) });
    });
    discoverInput.addEventListener("input", () => {
      discoverReadout.textContent = videoLabel(Number(discoverInput.value));
      host.updateSettings({ minRecentVideos: Number(discoverInput.value) });
    });
    tabUnsub.addEventListener("click", () => {
      section = "unsubscribe";
      refresh();
    });
    tabSub.addEventListener("click", () => {
      section = "subscribe";
      refresh();
    });
    function data() {
      const now = Date.now();
      const snap = host.scan.snapshot();
      const settings = host.getSettings();
      const cleaner = buildCleanerView({
        channels: snap.channels,
        videosByChannel: snap.videos,
        watchedIds: snap.watchedIds,
        wouldWatchIds: host.marks.wouldWatch,
        whitelist: host.marks.whitelist,
        coverage: snap.coverage,
        settings,
        now
      });
      const discover = buildRecommendationRows({
        entries: snap.history,
        subscribedIds: snap.subscribedIds,
        dismissedIds: host.marks.dismissed,
        settings,
        now
      });
      return { cleaner, discover, settings, snap };
    }
    function syncControls() {
      const settings = host.getSettings();
      const now = Date.now();
      windowReadout.textContent = formatWindowLabel(settings.windowDays, now);
      skipReadout.textContent = `${settings.minSkipPercent}%`;
      discoverReadout.textContent = videoLabel(settings.minRecentVideos);
      if (document.activeElement !== windowInput) windowInput.value = String(settings.windowDays);
      if (document.activeElement !== skipInput) skipInput.value = String(settings.minSkipPercent);
      if (document.activeElement !== discoverInput) discoverInput.value = String(settings.minRecentVideos);
    }
    function refresh() {
      const { cleaner, discover, snap } = data();
      renderScanPanel(host, scanHost, { variant: "compact" });
      syncControls();
      skipSummary.textContent = unsubscribeSummary(cleaner.unsubscribeCount, cleaner.keptCount);
      discoverSummaryEl.textContent = discoverSummary(discover.length);
      const unsubOn = section === "unsubscribe";
      tabUnsub.textContent = `To Unsubscribe (${cleaner.unsubscribeCount})`;
      tabSub.textContent = `To Subscribe (${discover.length})`;
      tabUnsub.className = unsubOn ? "ytman-tab is-on" : "ytman-tab";
      tabSub.className = unsubOn ? "ytman-tab" : "ytman-tab is-on";
      tabUnsub.setAttribute("aria-selected", unsubOn ? "true" : "false");
      tabSub.setAttribute("aria-selected", unsubOn ? "false" : "true");
      const key = unsubOn ? unsubscribeKey(cleaner, snap.progress.subsFound) : discoverKey(discover);
      if (key !== listKey) {
        const switched = listKey !== "" && listKey.slice(0, listKey.indexOf("\n")) !== key.slice(0, key.indexOf("\n"));
        listKey = key;
        const nodes = unsubOn ? unsubscribeNodes(cleaner, snap.progress.subsFound) : subscribeNodes(discover);
        if (switched) {
          const fragment = document.createDocumentFragment();
          for (const node of nodes) fragment.append(node);
          list.replaceChildren(fragment);
          list.scrollTop = 0;
        } else {
          replaceChildrenPreservingScroll(list, nodes);
        }
      }
      paintActions(cleaner.unsubscribeRows);
    }
    function unsubscribeKey(cleaner, subsFound) {
      const rows = cleaner.unsubscribeRows;
      const lines = ["unsubscribe", String(rows.length)];
      if (!rows.length) {
        lines.push(subsFound ? "has-subs" : "no-subs");
        return lines.join("\n");
      }
      for (const row of rows) {
        lines.push(
          [row.channelId, row.name, row.skipPercentLabel, String(row.stats?.watched ?? 0), String(row.stats?.skipped ?? 0), row.avatarUrl ?? "", selected.has(row.channelId) ? "1" : "0"].join(
            "|"
          )
        );
      }
      return lines.join("\n");
    }
    function discoverKey(rows) {
      const lines = ["subscribe", host.isBulkRunning() ? "busy" : "ready", String(rows.length)];
      if (!rows.length) {
        lines.push(host.scan.snapshot().coverage.scannedCount ? "scanned" : "empty");
        return lines.join("\n");
      }
      for (const row of rows) {
        lines.push(
          [row.channelId, row.channelName, String(row.uniqueVideos), row.avatarUrl ?? "", subscribing.has(row.channelId) ? "1" : "0"].join("|")
        );
      }
      return lines.join("\n");
    }
    function unsubscribeNodes(cleaner, subsFound) {
      const rows = cleaner.unsubscribeRows;
      if (!rows.length) {
        return [
          el("div", { class: "ytman-empty" }, [
            el("h3", {}, [subsFound ? "No channels at this skip rate" : "Nothing scanned yet"]),
            el("p", {}, [
              subsFound ? "Lower the unsubscribe threshold, or keep dragging until the count looks right." : "Scan reads subscriptions, watch history, and uploads inside the time window."
            ])
          ])
        ];
      }
      return rows.map(renderUnsubRow);
    }
    function subscribeNodes(rows) {
      if (!rows.length) {
        const scanned = host.scan.snapshot().coverage.scannedCount > 0;
        return [
          el("div", { class: "ytman-empty" }, [
            el("h3", {}, ["No channels to subscribe to"]),
            el("p", {}, [
              scanned ? "Lower the discover threshold to include channels you have watched less often." : "Scan watch history to find channels you are not subscribed to."
            ])
          ])
        ];
      }
      return rows.map(renderSubRow);
    }
    function renderUnsubRow(row) {
      const checkbox = el("input", { type: "checkbox", "aria-label": `Select ${row.name}` });
      checkbox.checked = selected.has(row.channelId);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) selected.add(row.channelId);
        else selected.delete(row.channelId);
        refresh();
      });
      const link = el("a", { class: "ytman-name", href: row.url, target: "_blank", rel: "noopener noreferrer" }, [row.name]);
      link.addEventListener("click", (event) => event.stopPropagation());
      const keep = el("button", { type: "button", class: "ytman-keep", "aria-pressed": "false" }, ["Keep"]);
      keep.addEventListener("click", () => {
        selected.delete(row.channelId);
        void host.marks.toggleWhitelist(row.channelId);
      });
      const watched = row.stats?.watched ?? 0;
      const skipped = row.stats?.skipped ?? 0;
      return el("article", { class: "ytman-row is-suggested" }, [
        el("div", { class: "ytman-row-head" }, [
          el("label", { class: "ytman-check" }, [checkbox]),
          el("div", { class: "ytman-identity" }, [
            avatar(row.avatarUrl, row.name, "ytman-avatar"),
            el("div", { class: "ytman-row-text" }, [
              el("div", { class: "ytman-name-line" }, [link, el("span", { class: "ytman-pct" }, [row.skipPercentLabel])]),
              el("div", { class: "ytman-breakdown" }, [`${watched} watched \xB7 ${skipped} skipped`])
            ])
          ]),
          el("div", { class: "ytman-row-buttons" }, [keep])
        ])
      ]);
    }
    function renderSubRow(row) {
      const link = el("a", { class: "ytman-name", href: row.url, target: "_blank", rel: "noopener noreferrer" }, [row.channelName]);
      const pending = subscribing.has(row.channelId);
      const subscribe = el("button", { type: "button", class: "ytman-btn ytman-btn-primary" }, [pending ? "Subscribing\u2026" : "Subscribe"]);
      subscribe.disabled = host.isBulkRunning() || pending;
      subscribe.addEventListener("click", () => void subscribeOne(row, subscribe));
      const dismiss = el("button", { type: "button", class: "ytman-btn" }, ["Dismiss"]);
      dismiss.addEventListener("click", () => {
        void host.marks.dismiss(row.channelId);
        host.notify(`Dismissed ${row.channelName}`, { label: "Undo", run: () => void host.marks.restore(row.channelId) });
      });
      const watchedLabel = row.uniqueVideos === 1 ? "1 video watched" : `${row.uniqueVideos} videos watched`;
      return el("article", { class: "ytman-row" }, [
        el("div", { class: "ytman-row-head ytman-row-discover" }, [
          el("div", { class: "ytman-identity" }, [
            avatar(row.avatarUrl, row.channelName, "ytman-avatar"),
            el("div", { class: "ytman-row-text" }, [link, el("div", { class: "ytman-breakdown" }, [watchedLabel])])
          ]),
          el("div", { class: "ytman-row-buttons" }, [subscribe, dismiss])
        ])
      ]);
    }
    function paintActions(rows) {
      if (section !== "unsubscribe") {
        actions.hidden = true;
        return;
      }
      actions.hidden = false;
      const ids = rows.map((row) => row.channelId);
      const allSelected = ids.length > 0 && ids.every((id) => selected.has(id));
      const selectAll = el("button", { type: "button", class: "ytman-btn" }, [allSelected ? "Clear selection" : "Select all"]);
      selectAll.disabled = ids.length === 0;
      selectAll.addEventListener("click", () => {
        if (allSelected) for (const id of ids) selected.delete(id);
        else for (const id of ids) selected.add(id);
        refresh();
      });
      const chosen = rows.filter((row) => selected.has(row.channelId));
      const unsubscribe = el("button", { type: "button", class: "ytman-btn ytman-btn-danger" }, [`Unsubscribe (${chosen.length})`]);
      unsubscribe.disabled = chosen.length === 0 || host.isBulkRunning();
      unsubscribe.addEventListener("click", () => void unsubscribeSelected(rows));
      actions.replaceChildren(selectAll, unsubscribe);
    }
    async function subscribeOne(row, button) {
      if (subscribing.has(row.channelId) || host.isBulkRunning()) return;
      subscribing.add(row.channelId);
      button.disabled = true;
      button.textContent = "Subscribing\u2026";
      try {
        await host.session.subscribe(row.channelId);
        await host.scan.noteSubscribed(row.channelId, row.channelName, row.avatarUrl);
        host.notify(`Subscribed to ${row.channelName}`);
      } catch (error) {
        host.notify(error instanceof Error ? error.message : "Could not subscribe");
      } finally {
        subscribing.delete(row.channelId);
        refresh();
      }
    }
    async function unsubscribeSelected(rows) {
      const chosen = rows.filter((row) => selected.has(row.channelId) && !host.marks.whitelist.has(row.channelId));
      if (!chosen.length) {
        host.notify("Select at least one channel.");
        return;
      }
      const confirmed = await host.confirm({
        title: `Unsubscribe from ${chosen.length} ${chosen.length === 1 ? "channel" : "channels"}?`,
        description: "Kept channels are excluded. ytman unsubscribes through your signed-in YouTube session, one channel at a time. You can stop partway through.",
        items: chosen.map((row) => row.name),
        confirmLabel: `Unsubscribe from ${chosen.length}`,
        danger: true
      });
      if (!confirmed) return;
      host.setBulkRunning(true);
      refresh();
      const dialog = host.progress("Unsubscribing");
      const queue = new BulkQueue(chosen, {
        delayMs: host.getSettings().bulkDelayMs,
        worker: async (row) => {
          if (host.marks.whitelist.has(row.channelId)) throw new Error("This channel is kept.");
          await host.session.unsubscribe(row.channelId, row.unsubscribeParams);
          await host.scan.noteUnsubscribed(row.channelId, Date.now());
          selected.delete(row.channelId);
        },
        onProgress: (event) => {
          dialog.setStatus(`${event.index + 1} of ${event.total}: ${event.item.name}`);
          dialog.log(`${event.ok ? "Unsubscribed" : "Failed"}: ${event.item.name}${event.error ? ` \u2014 ${event.error}` : ""}`, event.ok);
        }
      });
      dialog.onStop(() => queue.stop());
      try {
        const results = await queue.run();
        const exported = results.map((result) => exportRowFromChannel(result.item, result.ok ? "unsubscribed" : `error: ${result.error ?? ""}`));
        await host.repo.saveLastExport(exported);
        const failed = results.filter((result) => !result.ok).length;
        dialog.setStatus(`Finished. ${results.length - failed} unsubscribed, ${failed} failed.`);
        dialog.addAction("Export CSV", () => host.exportFile(datedName("ytman-unsubscribed", "csv"), toCsv(exported), "text/csv"));
        dialog.addAction("Export JSON", () => host.exportFile(datedName("ytman-unsubscribed", "json"), toJson(exported), "application/json"));
      } finally {
        dialog.finish();
        host.setBulkRunning(false);
        refresh();
      }
    }
    const onRender = () => refresh();
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, 200);
    };
    container.addEventListener("ytman-render", onRender);
    const unsubScan = host.scan.subscribe(schedule);
    const unsubMarks = host.marks.subscribe(refresh);
    clear(container);
    container.append(root);
    refresh();
    return () => {
      window.clearTimeout(timer);
      container.removeEventListener("ytman-render", onRender);
      unsubScan();
      unsubMarks();
    };
  }
  function slider(name, label, min, max) {
    return el("input", {
      type: "range",
      min: String(min),
      max: String(max),
      "aria-label": label,
      "data-ytman-slider": name
    });
  }
  function videoLabel(count) {
    return count === 1 ? "1 video" : `${count} videos`;
  }

  // src/app/start.ts
  async function startYtman(options) {
    ensureStyles();
    const repo = new YtmanRepository(options.storage);
    const settings = sanitizeSettings(await repo.getSettings());
    const marks = new UserMarks(repo);
    await marks.hydrate();
    const state = { settings };
    const scan = new ScanService({
      session: options.session,
      repo,
      getSettings: () => state.settings
    });
    await scan.hydrate();
    const overlayParent = options.mode === "page" ? options.root ?? document.body : null;
    const shell = createShell({
      mode: options.mode,
      parent: overlayParent,
      session: options.session,
      repo,
      scan,
      marks,
      getSettings: () => state.settings,
      setSettings: (next) => {
        state.settings = next;
        void repo.saveSettings(next);
      }
    });
    if (options.showLauncher !== false && options.mode === "overlay") {
      const launcher = mountLauncher(shell.open, scan);
      options.registerMenuCommand?.("Open ytman", shell.open);
      shell.onCloseExtra = () => {
        launcher.hidden = false;
      };
    } else if (options.mode === "page") {
      shell.open();
    }
    void options.session.info().then((info) => {
      if (!info.loggedIn) shell.setBanner("Sign in to YouTube in this browser, then reopen ytman.");
    }).catch((error) => {
      shell.setBanner(error instanceof Error ? error.message : "Could not reach your YouTube session.");
    });
  }
  function mountLauncher(open, scan) {
    const existing = document.getElementById("ytman-launcher");
    if (existing) existing.remove();
    const button = el("button", { id: "ytman-launcher", type: "button" }, ["ytman"]);
    const mobile = location.hostname.startsWith("m.") || window.matchMedia("(max-width: 800px)").matches;
    if (mobile) button.classList.add("is-mobile");
    button.addEventListener("click", open);
    const paint = () => {
      const snap = scan.snapshot();
      if (snap.status === "running" || snap.status === "paused") {
        if (snap.phase === "uploads" && snap.progress.uploadsTotal) {
          button.textContent = `ytman ${snap.progress.uploadsDone}/${snap.progress.uploadsTotal}`;
        } else button.textContent = snap.status === "paused" ? "ytman paused" : `ytman ${snap.phase}`;
      } else button.textContent = "ytman";
    };
    scan.subscribe(paint);
    document.documentElement.append(button);
    window.setInterval(() => {
      if (!document.getElementById("ytman-launcher")) document.documentElement.append(button);
    }, 3e3);
    document.addEventListener("yt-navigate-finish", () => {
      if (!document.getElementById("ytman-launcher")) document.documentElement.append(button);
    });
    return button;
  }
  function createShell(input) {
    let active = tools[0];
    let cleanup = () => {
    };
    let opened = false;
    let previousOverflow = "";
    let keyBlocker = null;
    const banner = el("div", { class: "ytman-banner" });
    banner.hidden = true;
    const app = el("div", { class: "ytman-app" });
    const toolHost = el("div", { id: "ytman-tool" });
    const nav = el("nav", { class: "ytman-nav", role: "tablist" });
    const modeToggle = el("div", { class: "ytman-mode", role: "group", "aria-label": "Display mode" });
    const close = el("button", { id: "ytman-close", type: "button", class: "ytman-btn", "aria-label": "Close ytman" }, ["Close"]);
    const headerActions = el("div", { class: "ytman-header-actions" }, [
      modeToggle,
      input.mode === "overlay" ? close : el("span", { class: "ytman-muted" }, ["Signed-in session"])
    ]);
    app.append(
      el("header", { class: "ytman-header" }, [
        el("div", { class: "ytman-brand" }, ["ytman", el("span", {}, [`YouTube Manager ${YTMAN_VERSION}`])]),
        headerActions
      ]),
      banner,
      nav,
      toolHost
    );
    const layer = input.mode === "overlay" ? el("div", { id: "ytman-overlay" }) : input.parent ?? document.body;
    if (input.mode === "page") layer.classList.add("ytman-page");
    if (input.mode === "overlay") layer.append(app);
    else layer.append(app);
    let bulkRunning = false;
    const hostBase = {
      mode: input.mode,
      session: input.session,
      repo: input.repo,
      scan: input.scan,
      marks: input.marks,
      getSettings: input.getSettings,
      updateSettings(patch) {
        const previous = input.getSettings().uiMode;
        input.setSettings(sanitizeSettings({ ...input.getSettings(), ...patch }));
        if (input.getSettings().uiMode !== previous) {
          paintMode();
          mountActive();
        } else toolHost.dispatchEvent(new Event("ytman-render"));
      },
      confirm: (options) => confirmDialog(layer, options),
      notify(message, action) {
        const toast = el("div", { class: "ytman-toast", role: "status" }, [message]);
        if (action) {
          const button = el("button", { type: "button", class: "ytman-btn" }, [action.label]);
          button.addEventListener("click", () => {
            action.run();
            toast.remove();
          });
          toast.append(button);
        }
        layer.append(toast);
        window.setTimeout(() => toast.remove(), action ? 6e3 : 3200);
      },
      exportFile: downloadFile,
      progress: (title) => openProgress(layer, title),
      isBulkRunning: () => bulkRunning,
      setBulkRunning(running) {
        bulkRunning = running;
      }
    };
    function paintMode() {
      modeToggle.replaceChildren();
      for (const mode of ["simple", "advanced"]) {
        const on = input.getSettings().uiMode === mode;
        const button = el("button", {
          type: "button",
          class: on ? "ytman-tab is-on" : "ytman-tab",
          "aria-pressed": on ? "true" : "false"
        }, [mode === "simple" ? "Simple" : "Advanced"]);
        button.addEventListener("click", () => {
          if (input.getSettings().uiMode !== mode) hostBase.updateSettings({ uiMode: mode });
        });
        modeToggle.append(button);
      }
    }
    function paintNav() {
      nav.replaceChildren();
      for (const tool of tools) {
        const button = el("button", {
          type: "button",
          class: tool.id === active.id ? "ytman-tab is-on" : "ytman-tab",
          role: "tab",
          "aria-selected": tool.id === active.id ? "true" : "false"
        }, [tool.label]);
        button.addEventListener("click", () => activate(tool));
        nav.append(button);
      }
    }
    function mountActive() {
      cleanup();
      const simple = input.getSettings().uiMode !== "advanced";
      nav.hidden = simple;
      if (simple) {
        cleanup = mountSimpleDashboard(toolHost, hostBase);
        return;
      }
      paintNav();
      cleanup = active.mount(toolHost, hostBase);
    }
    function activate(tool) {
      active = tool;
      mountActive();
    }
    function open() {
      if (input.mode === "overlay" && !layer.isConnected) document.documentElement.append(layer);
      const launcher = document.getElementById("ytman-launcher");
      if (launcher) launcher.hidden = true;
      if (!opened) {
        opened = true;
        paintMode();
        mountActive();
      }
      if (input.mode === "overlay") {
        previousOverflow = document.documentElement.style.overflow;
        document.documentElement.style.overflow = "hidden";
        keyBlocker = (event) => {
          if (!layer.contains(event.target)) return;
          if (event.key === "Escape") closeShell();
          event.stopPropagation();
        };
        document.addEventListener("keydown", keyBlocker, true);
        close.focus();
      }
    }
    const shell = {
      open,
      setBanner(text) {
        banner.hidden = false;
        banner.textContent = text;
      }
    };
    function closeShell() {
      if (input.mode !== "overlay") return;
      layer.remove();
      document.documentElement.style.overflow = previousOverflow;
      if (keyBlocker) document.removeEventListener("keydown", keyBlocker, true);
      opened = false;
      cleanup();
      cleanup = () => {
      };
      shell.onCloseExtra?.();
    }
    close.addEventListener("click", closeShell);
    return shell;
  }

  // src/entries/userscript.ts
  function pageWindow() {
    if (typeof unsafeWindow !== "undefined" && unsafeWindow) return unsafeWindow;
    return window;
  }
  function registerMenu(label, onClick) {
    const scope = globalThis;
    try {
      if (typeof scope.GM_registerMenuCommand === "function") {
        scope.GM_registerMenuCommand(label, onClick);
        return;
      }
      scope.GM?.registerMenuCommand?.(label, onClick);
    } catch {
    }
  }
  function main() {
    if (window.top !== window.self) return;
    document.addEventListener(
      "keydown",
      (event) => {
        const overlay = document.getElementById("ytman-overlay");
        if (!overlay?.contains(event.target)) return;
        if (event.key === "Escape") document.getElementById("ytman-close")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        event.stopPropagation();
      },
      true
    );
    const page = pageWindow();
    if (page.__ytmanLoaded) return;
    page.__ytmanLoaded = true;
    void openStorage(page.indexedDB).then(
      (storage) => startYtman({
        storage,
        mode: "overlay",
        showLauncher: true,
        registerMenuCommand: registerMenu,
        session: createPageSession({
          getYtcfg: () => asYtcfg(page.ytcfg),
          getCookie: () => page.document.cookie,
          origin: page.location.origin
        })
      })
    ).catch((error) => {
      console.error("ytman could not start", error);
      const note = document.createElement("div");
      note.textContent = `ytman could not start: ${error instanceof Error ? error.message : String(error)}`;
      note.style.cssText = "position:fixed;right:12px;bottom:88px;z-index:2147483646;background:#3a1616;color:#fff;padding:10px 12px;border-radius:10px;max-width:280px";
      document.documentElement.append(note);
    });
  }
  main();
})();
