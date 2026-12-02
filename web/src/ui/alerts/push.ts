// Web Push in this browser (R-40, R-41, R-54): subscribe through the service worker's push manager
// with the VAPID public key of the build (`VITE_VAPID_PUBLIC_KEY`), and tell the server through
// `push_subscribe` (endpoint, keys and scope; the user comes from the session). Turning alerts off
// calls `push_unsubscribe` and drops the subscription. Without the key, a service worker or the
// Push API, push is simply off and the tab alerts on its own.
const VAPID_KEY: string = (import.meta.env?.VITE_VAPID_PUBLIC_KEY as string | undefined) ?? '';
const SUBSCRIBE_TIMEOUT_MS = 10_000;

export interface RpcClient {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

export class PushError extends Error {}

/** Whether this build and browser can use Web Push at all. */
export function pushSupported(key = VAPID_KEY): boolean {
  return (
    Boolean(key) &&
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof window !== 'undefined' &&
    'PushManager' in window
  );
}

export function base64UrlBytes(text: string): Uint8Array<ArrayBuffer> {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function within<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new PushError('timeout')), ms)),
  ]);
}

/** The protocol version push_subscribe and push_unsubscribe check (app_private.protocol_check). */
export const PUSH_PROTOCOL_VERSION = 2;

/** Calls a push RPC with `{p}`; anything but `{status: 'ok'}` throws. */
export async function pushRpc(
  client: RpcClient,
  fn: 'push_subscribe' | 'push_unsubscribe',
  p: Record<string, unknown>,
): Promise<void> {
  const { data, error } = await client.rpc(fn, {
    p: { protocol_version: PUSH_PROTOCOL_VERSION, ...p },
  });
  if (error) throw new PushError(error.message);
  if ((data as { status?: string } | null)?.status !== 'ok') throw new PushError(fn);
}

/** Subscribes this browser and registers it with `scope`; true when the server has it. */
export async function enablePush(
  client: RpcClient,
  scope: 'all' | 'priority',
  key = VAPID_KEY,
): Promise<boolean> {
  if (!pushSupported(key)) return false;
  const reg = await within(navigator.serviceWorker.ready, SUBSCRIBE_TIMEOUT_MS);
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await within(
      reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: base64UrlBytes(key),
      }),
      SUBSCRIBE_TIMEOUT_MS,
    ));
  const json = sub.toJSON();
  await pushRpc(client, 'push_subscribe', {
    endpoint: json.endpoint,
    p256dh: json.keys?.p256dh,
    auth: json.keys?.auth,
    scope,
  });
  return true;
}

/** Tells the server to stop and drops this browser's subscription. */
export async function disablePush(client: RpcClient): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager?.getSubscription();
  if (!sub) return;
  try {
    await pushRpc(client, 'push_unsubscribe', { endpoint: sub.endpoint });
  } finally {
    await sub.unsubscribe().catch(() => false);
  }
}
