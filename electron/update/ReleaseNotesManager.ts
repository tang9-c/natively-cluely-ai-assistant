
import { net } from "electron";

export const releaseRepository = { owner: 'tang9-c', repo: 'natively-cluely-ai-assistant' };

export interface ReleaseNoteSection {
    title: string;
    items: string[];
}

export interface ParsedReleaseNotes {
    version: string;
    summary: string;
    sections: ReleaseNoteSection[];
    fullBody: string; // Fallback
    url: string;
    assets: ReleaseAsset[];
}

export interface ReleaseAsset {
    name: string;
    downloadUrl: string;
    size: number;
}

export function extractReleaseSemver(tag: string): string | null {
    const match = String(tag).match(/(?:^|v)(\d+\.\d+\.\d+)(?:$|[-+])/);
    return match?.[1] ?? null;
}

export function selectMacDmgAsset(assets: ReleaseAsset[], arch: string): ReleaseAsset | undefined {
    const dmgAssets = assets.filter(asset => asset.name.toLowerCase().endsWith('.dmg'));
    if (arch === 'arm64') {
        return dmgAssets.find(asset => /-arm64\.dmg$/i.test(asset.name));
    }
    if (arch === 'x64') {
        return dmgAssets.find(asset => !/-arm64\.dmg$/i.test(asset.name));
    }
    return undefined;
}

export class ReleaseNotesManager {
    private static instance: ReleaseNotesManager;
    private cachedNotes: ParsedReleaseNotes | null = null;
    private cachedAt: number = 0;
    // 10 minutes — keeps the cache useful for repeated UI lookups in a single
    // session but ensures autoUpdater-triggered fetches don't read stale data.
    private static readonly CACHE_TTL_MS = 10 * 60 * 1000;
    private constructor() { }

    public static getInstance(): ReleaseNotesManager {
        if (!ReleaseNotesManager.instance) {
            ReleaseNotesManager.instance = new ReleaseNotesManager();
        }
        return ReleaseNotesManager.instance;
    }

    public async fetchUpdateNotes(info: { version: string; tag?: string }): Promise<ParsedReleaseNotes | null> {
        if (info.tag && extractReleaseSemver(info.tag) !== info.version) return null;
        const notes = await this.fetchReleaseNotes(info.tag || 'latest', true);
        return notes && extractReleaseSemver(notes.version) === info.version ? notes : null;
    }

    public async fetchReleaseNotes(version: string, forceRefresh = false): Promise<ParsedReleaseNotes | null> {
        const cacheFresh =
            this.cachedNotes &&
            this.cachedNotes.version === version &&
            Date.now() - this.cachedAt < ReleaseNotesManager.CACHE_TTL_MS;

        if (!forceRefresh && cacheFresh) {
            console.log("[ReleaseNotesManager] Returning cached release notes for", version);
            return this.cachedNotes;
        }

        console.log(`[ReleaseNotesManager] Fetching release notes for ${version}...`);

        try {
            let url = "";
            if (version === 'latest') {
                url = `https://api.github.com/repos/${releaseRepository.owner}/${releaseRepository.repo}/releases/latest`;
            } else {
                const tag = version.startsWith('v') ? version : `v${version}`;
                url = `https://api.github.com/repos/${releaseRepository.owner}/${releaseRepository.repo}/releases/tags/${encodeURIComponent(tag)}`;
            }

            const response = await this.makeRequest(url);

            if (!response) {
                console.warn("[ReleaseNotesManager] Failed to fetch release notes from API.");
                return null;
            }

            const data = JSON.parse(response);
            const body = data.body || "";
            const htmlUrl = data.html_url || "";
            const tagName = data.tag_name || version; // Use tag_name from API if available
            const assets: ReleaseAsset[] = Array.isArray(data.assets)
                ? data.assets.flatMap((asset: any) => {
                    const name = typeof asset?.name === 'string' ? asset.name : '';
                    const downloadUrl = typeof asset?.browser_download_url === 'string'
                        ? asset.browser_download_url
                        : '';
                    const validUrlPrefix = `https://github.com/${releaseRepository.owner}/${releaseRepository.repo}/releases/download/`;
                    if (!name || !downloadUrl.startsWith(validUrlPrefix)) return [];
                    return [{ name, downloadUrl, size: Number(asset?.size) || 0 }];
                })
                : [];

            const parsed = this.parseReleaseNotes(body, tagName, htmlUrl, assets);
            this.cachedNotes = parsed;
            this.cachedAt = Date.now();
            return parsed;

        } catch (error) {
            console.error("[ReleaseNotesManager] Error fetching release notes:", error);
            return null;
        }
    }

    private parseReleaseNotes(body: string, version: string, url: string, assets: ReleaseAsset[]): ParsedReleaseNotes {
        console.log(`[ReleaseNotesManager] Parsing body for ${version}. Length: ${body.length}`);
        const sectionAliases: Record<string, string> = {
            '发布摘要': 'Summary',
            '新增功能': "What's New",
            '改进': 'Improvements',
            '修复': 'Fixes',
            '技术变更': 'Technical',
        };
        const bulletSections = ["What's New", "Improvements", "Fixes", "Technical"];

        const sections: ReleaseNoteSection[] = [];
        const [intro, ...rawSections] = body.replace(/\r\n/g, '\n').split(/^## +/m);
        const plain = (line: string) => line.replace(/\*\*/g, '').trim();
        let summary = plain(intro).split(/\n\s*\n/)[0].replace(/\n/g, ' ');

        for (const raw of rawSections) {
            const [heading, ...lines] = raw.trim().split('\n');
            const title = sectionAliases[heading.trim()] ?? heading.trim();
            if (title === 'Summary') {
                summary = plain(lines.join(' '));
                continue;
            }
            const legacy = bulletSections.includes(title);
            if (!legacy && (!/[\u4e00-\u9fff]/.test(title) || /下载|安装|构建信息/.test(title))) continue;

            const items: string[] = [];
            for (const [index, line] of lines.entries()) {
                const text = plain(line);
                if (!text) continue;
                if (/^[-*] /.test(text)) {
                    items.push(text.slice(2).trim());
                } else if (!legacy && text.startsWith('|')) {
                    // Skip Markdown table headers and separators.
                    if (/^\s*\|\s*:?-{3}/.test(lines[index + 1] ?? '') || /^[|\s:-]+$/.test(text)) continue;
                    const cells = text.split('|').map(cell => cell.trim()).filter(Boolean);
                    if (cells.length) items.push(cells.join('：'));
                } else if (!legacy) {
                    items.push(text);
                }
            }
            if (items.length) sections.push({ title, items });
        }

        return {
            version,
            summary,
            sections,
            fullBody: body, // Keep raw body for reference/logging
            url,
            assets,
        };
    }

    private makeRequest(url: string): Promise<string | null> {
        return new Promise((resolve) => {
            const request = net.request(url);

            request.on('response', (response) => {
                if (response.statusCode !== 200) {
                    console.warn(`[ReleaseNotesManager] HTTP ${response.statusCode} for ${url}`);
                    resolve(null);
                    return;
                }

                const chunks: Buffer[] = [];
                response.on('data', (chunk) => {
                    chunks.push(chunk);
                });

                response.on('end', () => {
                    resolve(Buffer.concat(chunks).toString('utf8'));
                });

                response.on('error', (err) => {
                    console.error("[ReleaseNotesManager] Stream error:", err);
                    resolve(null);
                });
            });

            request.on('error', (err) => {
                console.error("[ReleaseNotesManager] Request error:", err);
                resolve(null);
            });

            request.end();
        });
    }

    public getCachedNotes(): ParsedReleaseNotes | null {
        return this.cachedNotes;
    }
}
