import type { AppUpdater } from 'electron-updater';
import { GitHubProvider } from 'electron-updater/out/providers/GitHubProvider';
import type { ProviderRuntimeOptions } from 'electron-updater/out/providers/Provider';
import { releaseRepository } from './ReleaseNotesManager';

export class CueUpGitHubProvider extends GitHubProvider {
    constructor(_options: unknown, updater: AppUpdater, runtime: ProviderRuntimeOptions) {
        super({ provider: 'github', ...releaseRepository }, updater, runtime);
    }

    override async getBlockMapFiles(baseUrl: URL, oldVersion: string, newVersion: string, override?: string | null) {
        const maps = await super.getBlockMapFiles(baseUrl, oldVersion, newVersion, override);
        const [previous, current] = maps;
        if (!/-sha-[a-f0-9]+\//i.test(current.pathname)) return maps;

        // Version substitution alone leaves the new commit SHA on the previous release.
        const { owner, repo } = releaseRepository;
        const response = await this.httpRequest(new URL(
            `https://api.github.com/repos/${owner}/${repo}/releases?per_page=100`
        ), { Accept: 'application/vnd.github+json' });
        const releases: { tag_name: string; draft: boolean; prerelease: boolean; assets: { name: string; state: string }[] }[] =
            JSON.parse(response ?? '[]');
        const filename = previous.pathname.split('/').pop();
        const release = releases.find(r => !r.draft && !r.prerelease &&
            r.tag_name.replace(/-sha-[a-f0-9]+$/i, '') === `v${oldVersion}` &&
            r.assets.some(asset => asset.name === filename && asset.state === 'uploaded'));
        // electron-updater falls back to the full installer on differential download errors.
        if (!release) throw new Error(`No published blockmap for ${oldVersion}`);
        previous.pathname = previous.pathname.replace(/\/download\/[^/]+\//, `/download/${release.tag_name}/`);
        return maps;
    }
}
