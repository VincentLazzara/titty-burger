// vitest:auction_alerts (push): the client RPCs carry the protocol version the server's gate
// requires, and a refusal is an error, never a silent "on".
import { describe, expect, test } from 'vitest';
import { base64UrlBytes, pushRpc, PushError, PUSH_PROTOCOL_VERSION, type RpcClient } from './push';

function client(reply: { data: unknown; error: { message: string } | null }) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const c: RpcClient = {
    rpc(fn, args) {
      calls.push({ fn, args });
      return Promise.resolve(reply);
    },
  };
  return { c, calls };
}

describe('pushRpc', () => {
  test('sends {p} with protocol_version', async () => {
    const { c, calls } = client({ data: { status: 'ok' }, error: null });
    await pushRpc(c, 'push_subscribe', { endpoint: 'https://fcm.googleapis.com/x', scope: 'all' });
    expect(calls).toEqual([
      {
        fn: 'push_subscribe',
        args: {
          p: {
            protocol_version: PUSH_PROTOCOL_VERSION,
            endpoint: 'https://fcm.googleapis.com/x',
            scope: 'all',
          },
        },
      },
    ]);
  });

  test('a status other than ok is an error', async () => {
    const { c } = client({ data: { status: 'invalid' }, error: null });
    await expect(pushRpc(c, 'push_subscribe', {})).rejects.toBeInstanceOf(PushError);
  });

  test('an RPC error is an error', async () => {
    const { c } = client({ data: null, error: { message: 'boom' } });
    await expect(pushRpc(c, 'push_unsubscribe', {})).rejects.toThrow('boom');
  });
});

test('base64UrlBytes decodes unpadded base64url', () => {
  expect([...base64UrlBytes('_-8')]).toEqual([0xff, 0xef]);
});
