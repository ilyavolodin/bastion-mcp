/** Regression tests for the combined code review (review-fixes.md), finding HIGH-23. */
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { Readable } from 'node:stream';
import { INTERNAL_SIG_HEADER, INTERNAL_TS_HEADER, signInternalRequest } from '@bastion-mcp/secrets';
import { describe, expect, it, vi } from 'vitest';
import { InternalRpcClient } from '../src/rpc/client';
import { opPath } from '../src/rpc/protocol';
import { createInternalRpcServer, type InternalRpcHandlers } from '../src/rpc/server';

const SECRET = 'a'.repeat(40);

const serve = async (handlers: Partial<InternalRpcHandlers>) => {
  const rpc = createInternalRpcServer({
    secret: SECRET,
    handlers: handlers as InternalRpcHandlers,
  });
  return rpc.listen(0, '127.0.0.1');
};

describe('HIGH-23 internal RPC', () => {
  it('refuses an oversized body before reading it all', async () => {
    const listener = await serve({});
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        { port: listener.port, method: 'POST', path: '/internal/v1/instances/i/op' },
        (res) => resolve(res.statusCode ?? 0),
      );
      req.on('error', reject);
      req.write(Buffer.alloc(33 * 1024 * 1024));
      // Never ended: an answer can only come from the size limit.
    });
    expect(status).toBe(413);
    await listener.close();
  }, 20_000);

  it('a failed session response reaches the caller', async () => {
    const listener = await serve({
      sessionResponse: async () => {
        throw new Error('no such session');
      },
    });
    const client = new InternalRpcClient({ secret: SECRET });
    await expect(
      client.forwardSessionResponse(`127.0.0.1:${listener.port}`, 's1', {}),
    ).rejects.toThrow();
    await client.close();
    await listener.close();
  });

  it('stops streaming when a slow reader goes away', async () => {
    const rpc = createInternalRpcServer({
      secret: SECRET,
      handlers: {
        op: async () => ({ kind: 'complete', result: {} }),
      } as unknown as InternalRpcHandlers,
    });
    const path = opPath('i');
    const body = JSON.stringify({
      method: 'tools/call',
      params: {},
      ctx: {
        principal: { userId: 'u1' },
        installationId: 'inst-1',
        era: 'modern',
        clientCapabilities: {},
        trace: {},
      },
    });
    const ts = Date.now();
    const sig = signInternalRequest({ ts, method: 'POST', path, body, secret: SECRET });
    const req = Object.assign(Readable.from([Buffer.from(body)]), {
      method: 'POST',
      url: path,
      headers: { [INTERNAL_TS_HEADER]: String(ts), [INTERNAL_SIG_HEADER]: sig },
    });
    // A response that is full and never drains: only 'close' can end the wait.
    const res = Object.assign(new EventEmitter(), {
      headersSent: false,
      writableFinished: false,
      destroyed: false,
      writeHead: vi.fn(),
      write: vi.fn(() => false),
      end: vi.fn(),
    });
    rpc.nodeHandler(req as never, res as never);
    await vi.waitFor(() => expect(res.write).toHaveBeenCalled());
    res.destroyed = true;
    res.emit('close');
    await vi.waitFor(() => expect(res.end).toHaveBeenCalled());
  });
});
