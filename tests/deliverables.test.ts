import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('deliverable metadata', () => {
  it('publishes a generated userscript that can auto-update from GitHub main', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    const script = readFileSync('ytman.user.js', 'utf8');
    const version = script.match(/\/\/ @version\s+(\S+)/)?.[1];
    expect(script).toContain('// @updateURL    https://raw.githubusercontent.com/lbr88-labs/ytman/main/ytman.user.js');
    expect(script).toContain('// @downloadURL  https://raw.githubusercontent.com/lbr88-labs/ytman/main/ytman.user.js');
    expect(version).toBe(pkg.version);
  });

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

  it('bumps the in-app version together with the package, manifest, and userscript header', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    expect(pkg.version).toBe('0.2.2');
    expect(readFileSync('src/version.ts', 'utf8')).toContain("export const YTMAN_VERSION = '0.2.2'");
    const header = readFileSync('scripts/userscript-header.txt', 'utf8');
    expect(header).toContain('// @version      0.2.2');
    expect(header).toContain('// @homepageURL  https://github.com/lbr88-labs/ytman');
    expect(header).toContain('// @updateURL    https://raw.githubusercontent.com/lbr88-labs/ytman/main/ytman.user.js');
    expect(header).toContain('// @downloadURL  https://raw.githubusercontent.com/lbr88-labs/ytman/main/ytman.user.js');
    expect(JSON.parse(readFileSync('extension/manifest.json', 'utf8')).version).toBe('0.2.2');
  });

  it('ships a Manifest V3 extension limited to YouTube', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    const manifest = JSON.parse(readFileSync('extension/manifest.json', 'utf8'));
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.version).toBe(pkg.version);
    expect(manifest.background.service_worker).toBe('background.js');
    expect(manifest.host_permissions).toEqual(['https://www.youtube.com/*', 'https://m.youtube.com/*']);
    expect(manifest.permissions).toEqual(['tabs', 'scripting']);
    expect(manifest.content_scripts[0].world).toBe('MAIN');
    expect(manifest.content_scripts.every((script: { matches: string[] }) => script.matches.includes('https://m.youtube.com/*'))).toBe(true);
  });
});
