// Service-role helpers on the local stack for the scenario driver and engine tests (Auth admin,
// PostgREST reads, Storage, test-only RPCs from supabase/seed.sql). Test code only.
import { randomUUID } from 'node:crypto';
import { loadStack, type Stack } from '../../blob/test-stack';

export class StackError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
    path: string,
  ) {
    super(`HTTP ${status} for ${path}: ${typeof body === 'string' ? body : JSON.stringify(body)}`);
  }
}

export interface ScenarioUser {
  id: string;
  email: string;
  password: string;
}

export class TestStack {
  readonly url: string;
  readonly anonKey: string;
  readonly serviceKey: string;

  constructor(stack: Stack = loadStack()) {
    this.url = stack.url.replace(/\/+$/, '');
    this.anonKey = stack.anonKey;
    this.serviceKey = stack.serviceRoleKey;
  }

  async request(
    method: string,
    path: string,
    options: {
      body?: unknown;
      token?: string;
      key?: string;
      data?: Uint8Array;
      headers?: Record<string, string>;
      raw?: boolean;
    } = {},
  ): Promise<unknown> {
    const headers: Record<string, string> = { apikey: options.key ?? this.anonKey };
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    let body: BodyInit | undefined;
    if (options.body !== undefined) {
      body = JSON.stringify(options.body);
      headers['content-type'] = 'application/json';
    } else if (options.data) {
      body = new Blob([options.data as Uint8Array<ArrayBuffer>]);
    }
    Object.assign(headers, options.headers);
    const res = await fetch(path.startsWith('http') ? path : this.url + path, {
      method,
      headers,
      body,
    });
    if (!res.ok) {
      const text = await res.text();
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        // plain text body
      }
      throw new StackError(res.status, parsed, path);
    }
    if (options.raw) return new Uint8Array(await res.arrayBuffer());
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  private service() {
    return { token: this.serviceKey, key: this.serviceKey };
  }

  async serviceRpc(name: string, p: Record<string, unknown>): Promise<Record<string, unknown>> {
    return (await this.request('POST', `/rest/v1/rpc/${name}`, {
      body: { p },
      ...this.service(),
    })) as Record<string, unknown>;
  }

  /** A confirmed email and password user, created through the Auth admin API. */
  async createUser(label: string): Promise<ScenarioUser> {
    const email = `wp09-${randomUUID().slice(0, 12)}-${label.toLowerCase()}@saver.test`;
    const password = `pw-${randomUUID()}`;
    const user = (await this.request('POST', '/auth/v1/admin/users', {
      body: { email, password, email_confirm: true },
      ...this.service(),
    })) as { id: string };
    return { id: user.id, email, password };
  }

  async deleteUser(id: string): Promise<void> {
    await this.request('DELETE', `/auth/v1/admin/users/${id}`, this.service());
  }

  async signIn(email: string, password: string): Promise<string> {
    const res = (await this.request('POST', '/auth/v1/token?grant_type=password', {
      body: { email, password },
    })) as { access_token: string };
    return res.access_token;
  }

  /** Revokes the session's refresh token (scope local). The access token stays valid until exp. */
  async logout(accessToken: string): Promise<void> {
    try {
      await this.request('POST', '/auth/v1/logout?scope=local', { token: accessToken });
    } catch (error) {
      if (!(error instanceof StackError) || ![401, 403, 404].includes(error.status)) throw error;
    }
  }

  /** Rows of public.<table>. filters: column -> PostgREST filter such as 'eq.<value>'. */
  async select(
    table: string,
    filters: Record<string, string>,
    token?: string,
  ): Promise<Record<string, unknown>[]> {
    const query = new URLSearchParams(filters).toString();
    return (await this.request('GET', `/rest/v1/${table}?${query}`, {
      token: token ?? this.serviceKey,
      key: token ? this.anonKey : this.serviceKey,
    })) as Record<string, unknown>[];
  }

  async serviceUpload(bucket: string, path: string, data: Uint8Array, mime: string) {
    await this.request('POST', `/storage/v1/object/${bucket}/${path}`, {
      ...this.service(),
      data,
      headers: { 'content-type': mime, 'x-upsert': 'true' },
    });
  }

  async serviceDownload(bucket: string, path: string): Promise<Uint8Array> {
    const signed = (await this.request('POST', `/storage/v1/object/sign/${bucket}/${path}`, {
      body: { expiresIn: 3600 },
      ...this.service(),
    })) as { signedURL: string };
    return (await this.request('GET', `/storage/v1${signed.signedURL}`, {
      key: this.serviceKey,
      raw: true,
    })) as Uint8Array;
  }

  /** Objects directly under prefix (service role). */
  async listObjects(
    bucket: string,
    prefix: string,
  ): Promise<{ name: string; id: string | null }[]> {
    return (await this.request('POST', `/storage/v1/object/list/${bucket}`, {
      body: { prefix, limit: 1000, offset: 0 },
      ...this.service(),
    })) as { name: string; id: string | null }[];
  }
}
