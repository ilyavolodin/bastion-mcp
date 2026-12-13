/** Regression test for the combined code review (review-fixes.md). */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Agent } from 'undici';
import { describe, expect, it } from 'vitest';
import { CapTracker } from '../src/connectors/caps';
import { createRemoteFetch } from '../src/connectors/remote';

describe('HIGH-14 remote upstream requests', () => {
  it('do not follow redirects', async () => {
    let followed = false;
    const server = createServer((req, res) => {
      if (req.url === '/start') res.writeHead(307, { location: '/elsewhere' }).end();
      else {
        followed = true;
        res.end('ok');
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const agent = new Agent();
    try {
      const remote = createRemoteFetch({
        agent,
        headers: { authorization: 'Bearer secret' },
        caps: new CapTracker({ installation: 'gh', messageBytes: 1000 }),
      });
      const { port } = server.address() as AddressInfo;
      await expect(remote(`http://127.0.0.1:${port}/start`, {})).rejects.toThrow();
      expect(followed).toBe(false);
    } finally {
      await agent.close();
      server.close();
    }
  });
});
