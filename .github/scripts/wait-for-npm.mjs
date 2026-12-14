import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const ATTEMPTS = 24;
class Retryable extends Error {}

async function get(url, signal, fetchImpl) {
  const response = await fetchImpl(url, { signal, redirect: 'manual', cache: 'no-store' });
  if (response.status === 200) return response;
  await response.body?.cancel();
  const message = `HTTP ${response.status} for ${url}`;
  if ([202, 404, 408, 429].includes(response.status) || response.status >= 500) {
    throw new Retryable(message);
  }
  throw new Error(message);
}

async function verify(expected, signal, fetchImpl) {
  const { name, version } = expected;
  const base = `https://registry.npmjs.org/${name}`;
  const response = await get(`${base}/${version}`, signal, fetchImpl);
  const published = await response.json();
  for (const key of ['name', 'version', 'mcpName', 'gitHead']) {
    if (key === 'gitHead' && published?.gitHead === undefined) continue;
    if (!expected[key] || published?.[key] !== expected[key]) {
      throw new Error(`Published ${key} does not match the release`);
    }
  }

  const tarball = `${base}/-/${name}-${version}.tgz`;
  if (published.dist?.tarball !== tarball) throw new Error('Unexpected npm dist.tarball');
  const archive = await get(tarball, signal, fetchImpl);
  const bytes = new Uint8Array(await archive.arrayBuffer());
  const digest = createHash('sha512').update(bytes).digest('base64');
  if (`sha512-${digest}` !== published.dist.integrity) {
    throw new Error('Tarball does not match npm dist.integrity');
  }
}

export async function waitForNpm(expected, { fetchImpl = fetch, sleep = delay, log = console.log } = {}) {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      // Share the request budget across metadata and the archive.
      await verify(expected, AbortSignal.timeout(10_000), fetchImpl);
      log(`Verified public npm metadata and tarball for ${expected.name}@${expected.version}`);
      return;
    } catch (error) {
      // fetch may reject a timed-out body read with AbortError.
      const networkError = error instanceof TypeError || ['TimeoutError', 'AbortError'].includes(error.name);
      if (!(error instanceof Retryable || networkError)) throw error;
      if (attempt === ATTEMPTS) {
        throw new Error(
          `npm visibility check failed: ${error.message}. Once public, dispatch the same tag ` +
          'with publish_npm=false and publish_mcp_registry=true.',
        );
      }
      const seconds = Math.min(5 * 2 ** (attempt - 1), 30);
      log(`npm check ${attempt}/${ATTEMPTS}: ${error.message}. Retrying in ${seconds}s`);
      await sleep(seconds * 1000);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  await waitForNpm({ ...pkg, gitHead: process.env.GITHUB_SHA });
}
