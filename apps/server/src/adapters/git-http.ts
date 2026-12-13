import { createSafeFetch, type OutboundPolicy } from '@bastion-mcp/auth';
import type { importFromGit } from '@bastion-mcp/plugins';

type HttpClient = NonNullable<Parameters<typeof importFromGit>[0]['http']>;

const MAX_REDIRECTS = 5;
/** A clone moves far more than an OAuth exchange does. */
const GIT_TIMEOUT_MS = 120_000;

const collect = async (body: unknown): Promise<Buffer | undefined> => {
  if (!body) return undefined;
  const chunks: Uint8Array[] = [];
  for await (const chunk of body as AsyncIterable<Uint8Array>) chunks.push(chunk);
  return Buffer.concat(chunks);
};

async function* chunksOf(response: Response): AsyncGenerator<Uint8Array> {
  if (!response.body) return;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) yield chunk;
}

/**
 * The HTTP client isomorphic-git clones with (8.8, 25.3): every request, redirects included, resolves its host once,
 * checks the address and connects to that address only, so a name cannot change between the check and the use.
 */
export const safeGitHttp = (policy: OutboundPolicy): HttpClient => {
  const safeFetch = createSafeFetch(fetch, { timeoutMs: GIT_TIMEOUT_MS, ...policy });
  return {
    async request({ url, method = 'GET', headers = {}, body }) {
      const payload = await collect(body);
      let target = url;
      let sent: Record<string, string> = { ...headers };
      for (let hop = 0; ; hop += 1) {
        const response = await safeFetch(target, {
          method,
          headers: sent,
          ...(payload ? { body: new Uint8Array(payload) } : {}),
        });
        const location = response.headers.get('location');
        if (response.status >= 300 && response.status < 400 && location && hop < MAX_REDIRECTS) {
          const next = new URL(location, target);
          // Credentials belong to the host they were given for.
          if (next.origin !== new URL(target).origin) {
            sent = Object.fromEntries(
              Object.entries(sent).filter(([name]) => name.toLowerCase() !== 'authorization'),
            );
          }
          target = next.href;
          await response.body?.cancel();
          continue;
        }
        const received: Record<string, string> = {};
        response.headers.forEach((value, name) => {
          received[name] = value;
        });
        return {
          url: target,
          method,
          statusCode: response.status,
          statusMessage: response.statusText,
          headers: received,
          body: chunksOf(response),
        };
      }
    },
  };
};
