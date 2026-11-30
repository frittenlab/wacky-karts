import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import viteConfig from '../vite.config';

/**
 * Static checks on the container/deploy configuration (PLAN.md §5.2):
 * security headers survive nginx's add_header inheritance rules, only
 * content-hashed Vite output is cached as immutable, the game media is
 * revalidated, and the production build ships no source maps. These read
 * the files as text; `make image-test` checks the same headers with
 * curl -I against the running image.
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8');

const NGINX = read('deploy/nginx.conf')
  .split('\n')
  .map((line) => line.replace(/#.*$/, ''))
  .join('\n');
const HEADERS = read('deploy/nginx-security-headers.conf');
const INCLUDE = 'include /etc/nginx/security-headers.conf;';

/** Body of every `location … { … }` block, keyed by its match spec. */
function locations(conf: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /location\s+([^{]+?)\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(conf)) !== null) {
    let depth = 1;
    let i = re.lastIndex;
    while (depth > 0 && i < conf.length) {
      if (conf[i] === '{') depth++;
      else if (conf[i] === '}') depth--;
      i++;
    }
    out.set(m[1]!.trim(), conf.slice(re.lastIndex, i - 1));
  }
  return out;
}

const LOCS = locations(NGINX);

describe('nginx security headers (PLAN.md §5.2)', () => {
  it('defines the required headers with `always`', () => {
    for (const name of ['X-Content-Type-Options', 'Referrer-Policy', 'Content-Security-Policy']) {
      expect(HEADERS, name).toMatch(new RegExp(`^add_header ${name} .+ always;$`, 'm'));
    }
    expect(HEADERS).toContain("default-src 'self'");
    expect(HEADERS).toContain("frame-ancestors 'none'");
  });

  it('includes them at server level', () => {
    const serverLevel = NGINX.replace(/location\s+[^{]+\{[^}]*\}/g, '');
    expect(serverLevel).toContain(INCLUDE);
  });

  it('re-includes them in every location that sets its own add_header', () => {
    expect(LOCS.size).toBeGreaterThanOrEqual(4);
    for (const [spec, body] of LOCS) {
      if (/\badd_header\b/.test(body)) expect(body, `location ${spec}`).toContain(INCLUDE);
    }
  });

  it('ships the include in the image', () => {
    expect(read('deploy/Dockerfile')).toContain(
      'COPY deploy/nginx-security-headers.conf /etc/nginx/security-headers.conf',
    );
  });
});

describe('asset caching', () => {
  it('serves only Vite output under /assets/, as immutable', () => {
    expect(existsSync(join(ROOT, 'public', 'assets'))).toBe(false);
    expect(LOCS.get('/assets/')).toContain('immutable');
  });

  it('revalidates the unhashed game media under /media/', () => {
    expect(CONFIG.assets.basePath).toBe('media');
    expect(existsSync(join(ROOT, 'public', 'media', 'manifest.json'))).toBe(true);
    const media = LOCS.get('/media/');
    expect(media).toBeDefined();
    expect(media).toMatch(/Cache-Control "no-cache"/);
    expect(media).not.toContain('immutable');
    expect(media).toContain('try_files $uri =404;');
  });
});

describe('production build', () => {
  it('emits no source maps', () => {
    expect(viteConfig.build?.sourcemap ?? false).toBe(false);
  });
});

describe('Helm chart', () => {
  const values = read('deploy/helm/wacky-karts/values.yaml');
  const deployment = read('deploy/helm/wacky-karts/templates/deployment.yaml');

  it('defaults the image tag to the chart appVersion', () => {
    expect(values).toMatch(/^ {2}tag: ''$/m);
    expect(read('deploy/helm/wacky-karts/templates/_helpers.tpl')).toContain(
      '.Values.image.tag | default .Chart.AppVersion',
    );
  });

  it('renders NOTES.txt from templates/', () => {
    expect(existsSync(join(ROOT, 'deploy/helm/wacky-karts/templates/NOTES.txt'))).toBe(true);
    expect(existsSync(join(ROOT, 'deploy/helm/wacky-karts/NOTES.txt'))).toBe(false);
  });

  it('names local kubeconform schemas in lowercase (Linux is case-sensitive)', () => {
    // kubeconform lowercases {{.ResourceKind}}; macOS hides a mismatch.
    expect(existsSync(join(ROOT, 'deploy/schemas/route.openshift.io/route_v1.json'))).toBe(true);
    const names = readdirSync(join(ROOT, 'deploy/schemas/route.openshift.io'));
    for (const name of names) expect(name).toBe(name.toLowerCase());
  });

  it('does not mount a service account token', () => {
    expect(deployment).toMatch(/^ {6}automountServiceAccountToken: false$/m);
  });
});
