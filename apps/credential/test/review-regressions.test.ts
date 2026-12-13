/** Regression tests for the combined code review (review-fixes.md). Each name carries the finding id. */
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli';
import {
  discoverEndpoints,
  type FetchFn,
  pollForToken,
  requestDeviceAuthorization,
} from '../src/device-flow';

const server = new URL('https://mcp.example.com');
const respond =
  (body: unknown): FetchFn =>
  async () =>
    new Response(JSON.stringify(body), { status: 200 });
const defaults = {
  deviceAuthorization: 'https://mcp.example.com/oauth/device/auth',
  token: 'https://mcp.example.com/oauth/token',
};

describe('HIGH-12 discovered endpoints stay on the Bastion origin', () => {
  it.each(['https://evil.example/token', 'http://mcp.example.com/oauth/token', 'not a url'])(
    'ignores a token endpoint of %s',
    async (token) => {
      const doc = { token_endpoint: token, device_authorization_endpoint: token };
      expect(await discoverEndpoints(server, respond(doc))).toEqual(defaults);
    },
  );

  it.each(['https://evil.example/device', 'javascript:alert(1)'])(
    'refuses a verification URL of %s',
    async (uri) => {
      const body = {
        device_code: 'd',
        user_code: 'u',
        verification_uri: 'https://mcp.example.com/oauth/device',
        verification_uri_complete: uri,
        expires_in: 10,
      };
      await expect(requestDeviceAuthorization(defaults, respond(body))).rejects.toThrow(/refused/);
    },
  );
});

describe('HIGH-13 a token cannot add lines to the git credential protocol', () => {
  const bad = 'tok\nhost=evil.example';

  it('from the token endpoint', async () => {
    await expect(
      pollForToken(
        defaults,
        { device_code: 'd', user_code: 'u', verification_uri: 'v', expires_in: 10 },
        {
          fetch: respond({ access_token: bad, token_type: 'Bearer' }),
          sleep: async () => undefined,
          now: () => 0,
        },
      ),
    ).rejects.toThrow();
  });

  it('from the stored credential', async () => {
    let out = '';
    const code = await runCli(['get'], {
      io: {
        readStdin: async () => 'protocol=https\nhost=mcp.example.com\n\n',
        stdout: (text: string) => {
          out += text;
        },
        stderr: () => undefined,
      },
      server: () => server,
      getAccessToken: async () => bad,
    });
    expect(code).toBe(1);
    expect(out).toBe('');
  });
});
