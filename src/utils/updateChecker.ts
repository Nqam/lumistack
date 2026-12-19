export const APP_VERSION = '1.0.2';
export const GITHUB_REPO_URL = 'https://github.com/Nqam/lumistack';
export const GITHUB_RELEASES_URL = 'https://github.com/Nqam/lumistack/releases';
const LATEST_RELEASE_API = 'https://api.github.com/repos/Nqam/lumistack/releases/latest';

export interface WebUpdateInfo {
  latestVersion: string;
  tagName: string;
  releaseNotes: string;
  releaseUrl: string;
  apkDownloadUrl?: string;
  hasUpdate: boolean;
}

export function parseVersionTriple(tagOrVersion: string): [number, number, number] | null {
  const m = tagOrVersion.match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function isNewerVersion(remoteTag: string, currentVersion: string): boolean {
  const r = parseVersionTriple(remoteTag);
  const c = parseVersionTriple(currentVersion);
  if (!r || !c) return false;
  if (r[0] !== c[0]) return r[0] > c[0];
  if (r[1] !== c[1]) return r[1] > c[1];
  return r[2] > c[2];
}

export async function checkLatestRelease(currentVersion = APP_VERSION): Promise<WebUpdateInfo> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 6000);
  try {
    const resp = await fetch(LATEST_RELEASE_API, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`GitHub API вернул ${resp.status}`);
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json: any = await resp.json();
    const tagName = String(json.tag_name ?? '');
    const htmlUrl = String(json.html_url ?? GITHUB_RELEASES_URL);
    const notes = String(json.body ?? '');
    const assets: Array<{ name?: string; browser_download_url?: string }> = Array.isArray(json.assets)
      ? json.assets
      : [];
    const apkAsset = assets.find((a) => String(a.name ?? '').toLowerCase().endsWith('.apk'));
    const parsed = parseVersionTriple(tagName);
    const latestVersion = parsed ? `${parsed[0]}.${parsed[1]}.${parsed[2]}` : tagName.replace(/^v/, '');

    return {
      latestVersion,
      tagName,
      releaseNotes: notes,
      releaseUrl: htmlUrl,
      apkDownloadUrl: apkAsset?.browser_download_url,
      hasUpdate: isNewerVersion(tagName, currentVersion),
    };
  } finally {
    window.clearTimeout(timeout);
  }
}
