import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('deliverable metadata', () => {
  it('keeps the userscript matches and grants minimal', () => {
    const header = readFileSync('scripts/userscript-header.txt', 'utf8');
    expect(header).toContain('// @match        https://www.youtube.com/*');
    expect(header).toContain('// @match        https://m.youtube.com/*');
    expect(header).toContain('// @grant        GM_registerMenuCommand');
    expect(header).toContain('// @grant        unsafeWindow');
    expect(header).not.toMatch(/@grant\s+GM_(xmlhttpRequest|setValue|getValue|download|cookie)/);
    const matches = header.match(/@match/g) ?? [];
    expect(matches).toHaveLength(2);
  });

  it('ships a Manifest V3 extension limited to YouTube', () => {
    const manifest = JSON.parse(readFileSync('extension/manifest.json', 'utf8'));
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.background.service_worker).toBe('background.js');
    expect(manifest.host_permissions).toEqual(['https://www.youtube.com/*', 'https://m.youtube.com/*']);
    expect(manifest.permissions).toEqual(['tabs', 'scripting']);
    expect(manifest.content_scripts[0].world).toBe('MAIN');
    expect(manifest.content_scripts.every((script: { matches: string[] }) => script.matches.includes('https://m.youtube.com/*'))).toBe(true);
  });
});
