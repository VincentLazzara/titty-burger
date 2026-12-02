// Worker simulation with the service role (docs/dev-plan/03 "Claim and completion"). Outputs are
// fixed by tools/fixtures/sync-scenarios/schema.json, so every driver writes the same rows.
// Test code only; tools/syncsim/worker.py is the reference.
import { sha256Hex } from '../../blob/sha256';
import { uuid7 } from '../hlc';
import type { TestStack } from './stack';

interface ClaimedJob {
  job_id: string;
  claim_token: string;
  user_id: string;
  item_id: string;
  kind: string;
  input_key: string;
  inputs: {
    assets: { bucket: string; path: string; sha256: string }[];
    item?: { title?: string };
  };
}

type Json = Record<string, unknown>;

/** Reads in a row that hand out no job before a claim finds the queue empty. */
const EMPTY_READS = 3;

export class Worker {
  private readonly claims = new Map<string, ClaimedJob[]>();

  constructor(
    private readonly stack: TestStack,
    private readonly users: Set<string>,
  ) {}

  /**
   * Claims at most one job of this scenario's users, the oldest message first. Every other job
   * that job_claim hands out is handed back with test_release_claim after the search. Returns
   * the number of jobs claimed (0 or 1).
   */
  async claim(queue: string): Promise<number> {
    let mine: ClaimedJob | null = null;
    const others: ClaimedJob[] = [];
    // A read that hands out nothing may only have met stale messages (job_claim deletes those of
    // jobs no longer queued), with this scenario's job behind them: stop after EMPTY_READS such
    // reads in a row, not the first.
    let empty = 0;
    for (let i = 0; i < 30 && mine === null && empty < EMPTY_READS; i++) {
      const res = await this.stack.serviceRpc('job_claim', { queue, vt_seconds: 600, max: 10 });
      const jobs = res.jobs as ClaimedJob[];
      for (const job of jobs) {
        if (mine === null && this.users.has(job.user_id)) mine = job;
        else others.push(job);
      }
      empty = jobs.length ? 0 : empty + 1;
    }
    for (const job of others) {
      await this.stack.serviceRpc('test_release_claim', {
        job_id: job.job_id,
        claim_token: job.claim_token,
      });
    }
    if (mine === null) return 0;
    this.claims.set(queue, [...(this.claims.get(queue) ?? []), mine]);
    return 1;
  }

  private take(queue: string, itemId: string | null): ClaimedJob {
    const jobs = this.claims.get(queue) ?? [];
    const index = jobs.findIndex((j) => itemId === null || j.item_id === itemId);
    if (index < 0) throw new Error(`no claimed ${queue} job${itemId ? ` for item ${itemId}` : ''}`);
    return jobs.splice(index, 1)[0];
  }

  private async object(userId: string, text: string, mime: string): Promise<Json> {
    const data = new TextEncoder().encode(text);
    const sha = await sha256Hex(data);
    await this.stack.serviceUpload('derived', `${userId}/${sha}`, data, mime);
    return { mime, bytes: data.length, sha256: sha, width: null, height: null };
  }

  private async outputs(job: ClaimedJob): Promise<Json[]> {
    const user = job.user_id;
    if (job.kind === 'polish') {
      const source = job.inputs.assets[0];
      const data = await this.stack.serviceDownload(source.bucket, source.path);
      if ((await sha256Hex(data)) !== source.sha256) {
        throw new Error('the polish input object does not match its sha256');
      }
      const asset = await this.object(user, `polished:${source.sha256}`, 'image/png');
      return [{ entity: 'assets', id: uuid7(), fields: { role: 'polished', ...asset } }];
    }
    if (job.kind === 'archive') {
      const assetId = uuid7();
      const asset = await this.object(
        user,
        `<html><body>archived ${job.input_key}</body></html>`,
        'text/html',
      );
      return [
        { entity: 'assets', id: assetId, fields: { role: 'article_html', ...asset } },
        {
          entity: 'reading_content',
          id: job.item_id,
          fields: {
            state: 'available',
            extracted_by: job.input_key.startsWith('asset:') ? 'extension_dom' : 'server_fetch',
            word_count: 2,
            html_asset_id: assetId,
            content_text: `archived ${job.input_key}`,
          },
        },
      ];
    }
    if (job.kind === 'transcribe') {
      const assetId = uuid7();
      const asset = await this.object(
        user,
        '{"segments": [{"start": 0, "text": "transcript"}]}',
        'application/json',
      );
      return [
        { entity: 'assets', id: assetId, fields: { role: 'transcript', ...asset } },
        {
          entity: 'transcripts',
          id: job.item_id,
          fields: {
            state: 'available',
            source: 'captions',
            language: 'en',
            segments_asset_id: assetId,
            text: 'transcript',
          },
        },
      ];
    }
    if (job.kind === 'title') {
      // WP-10.38: the AI title, its facts and the title it was made from.
      return [
        {
          entity: 'item_attributes',
          id: job.item_id,
          fields: {
            ai_title: 'Scenario Name',
            ai_facts: { details: ['Signed'] },
            ai_basis: job.inputs.item?.title ?? null,
            ai_model: 'scenario',
          },
        },
      ];
    }
    return [];
  }

  async complete(queue: string, itemId: string | null): Promise<Json> {
    const job = this.take(queue, itemId);
    return this.stack.serviceRpc('job_complete', {
      job_id: job.job_id,
      claim_token: job.claim_token,
      input_key: job.input_key,
      outputs: await this.outputs(job),
    });
  }

  async fail(
    queue: string,
    itemId: string | null,
    options: { retryable: boolean; outcome?: string; error: string },
  ): Promise<Json> {
    const job = this.take(queue, itemId);
    const p: Json = {
      job_id: job.job_id,
      claim_token: job.claim_token,
      error: options.error,
      retryable: options.retryable,
    };
    if (options.outcome) p.outcome = options.outcome;
    return this.stack.serviceRpc('job_fail', p);
  }
}
