export interface ExportRow {
  channelId: string;
  name: string;
  url: string;
  watched: number | '';
  wouldWatch: number | '';
  skipped: number | '';
  unknown: number | '';
  skipPercent: string;
  latestUpload: string;
  whitelisted: boolean;
  status: string;
}

export const EXPORT_COLUMNS: (keyof ExportRow)[] = [
  'channelId',
  'name',
  'url',
  'watched',
  'wouldWatch',
  'skipped',
  'unknown',
  'skipPercent',
  'latestUpload',
  'whitelisted',
  'status',
];

function csvCell(value: unknown): string {
  let text = value == null ? '' : String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function toCsv(rows: readonly ExportRow[]): string {
  const lines = [EXPORT_COLUMNS.join(',')];
  for (const row of rows) {
    lines.push(EXPORT_COLUMNS.map((column) => csvCell(row[column])).join(','));
  }
  return `${lines.join('\n')}\n`;
}

export function toJson(rows: readonly ExportRow[]): string {
  return `${JSON.stringify(rows, null, 2)}\n`;
}

export function channelUrl(channelId: string): string {
  return `https://www.youtube.com/channel/${channelId}`;
}

export function videoUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`;
}
