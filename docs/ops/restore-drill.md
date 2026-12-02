# Restore drill (RESTORE-01)

This drill proves that the library, with its files, can be restored (SYS-05, WP-5.3). You restore the latest database backup into a separate project, copy the R2 mirror into the Storage of that project, check every object, and open the library from a test build. Production is never changed. You delete the drill project at the end.

| ID | Step | Expected |
| --- | --- | --- |
| RESTORE-01 | Restore the latest database backup into a clean project, copy R2 into its Storage, run `verify_assets`, point a test build at it and open the library | every `uploaded` asset has its object; sampled hashes match; items open with originals, notes and context |

Do the drill before the first release, then again after a change to the backup or the Storage layout. It takes about one hour for a small library. Most of the time is the Supabase restore and the media copy.

## How it works

- **Database.** Supabase makes a daily backup of the production project (Pro plan, 7 days). The backup contains the `storage.objects` rows, but not the files.
- **Media.** Each night the worker runs the `mirror` maintenance job: `rclone sync` from the Storage S3 endpoint to the R2 bucket `saver-mirror` (`originals/` and `derived/`). Objects that were deleted or replaced move to `saver-mirror-deleted/<date>/`. An R2 lifecycle rule deletes them after 30 days.
- **Restore.** `restore-media` copies `saver-mirror` into the Storage of the drill project. It uses `rclone copy --no-check-dest`. A restored database already has a `storage.objects` row for each object, so Storage reports each object as present with the correct size, even when there are no bytes. A normal copy skips all of these objects ("Unchanged skipping"), and the bytes stay missing.
- **Verification.** `verify-assets` reads every `uploaded` asset row and sends a ranged GET (`Range: bytes=0-0`) for its object. The GET reads the stored bytes. HEAD, the Storage list API and the S3 listing read only the `storage.objects` rows. They report "present" for an object whose bytes are missing, so do not use them. Then it downloads a random sample of objects and compares their sha256 with the asset rows.

The commands are in `worker/saver_worker/handlers/maintenance.py`. Run them from the repository with `uv`, or in the worker image.

## 0. Before you start

You need:

- The production project, with daily backups confirmed (`docs/ops/supabase-setup.md`, section 1).
- The mirror in operation. The worker environment file has the mirror settings (`worker/.env.example`), and the last `mirror` job finished.
- A second R2 API token for the drill: R2 > Manage API Tokens > Create Account API token, permission **Object Read only**, both buckets. With this token, the drill cannot change the mirror.
- A Mac with this repository, `uv`, `rclone` 1.75.1 and Xcode. Alternatively, run the `maintenance` commands in the worker image (see step 3).
- The results table at the end of this file. At each step, write the clock time in the table.

Safety rules:

- Never run a worker against the drill project.
- Never write production keys in `drill.env`. Never write drill keys in the worker environment file.
- Do not copy into production with `restore-media`. The drill target is always the drill project.

## 1. Check the mirror (T0)

Write **T0** (the drill starts).

On the home box:

```
cd ~/saver/worker   # the folder with compose.yaml
docker compose logs --since 30h worker | grep '"mirror_bucket"'
```

Expected: one line for `originals` and one line for `derived` from last night, each with `"exit_code":0`. Write the date of the mirror (the `day` field).

If there is no line, run the mirror now and look at the result:

```
docker compose run --rm --entrypoint python worker -m saver_worker.handlers.maintenance mirror
```

The command prints one JSON summary per bucket. `exit_code` must be 0.

## 2. Restore the database into a new project (T1)

Use the newest daily backup that is older than the mirror date from step 1. Objects that were uploaded after the mirror are not in R2.

Option A (preferred). In the Supabase dashboard, open the production project. Go to Database > Backups and select **Restore to a new project** for that backup. Name: `saver-drill-<YYYYMMDD>`. Region: the same as production. Organization: the same Pro organization. **Verify at run time:** the menu name, and that the Pro plan offers this for daily backups.

Option B. Download the backup (Database > Backups > Download). Create a new empty project `saver-drill-<YYYYMMDD>`. Restore the file with `psql` as the Supabase guide "Restore a dashboard backup" says. **Verify at run time:** the guide's steps, and that the `storage` schema rows (`storage.buckets`, `storage.objects`) are in the restored data.

When the project is ready, write **T1**. Then stop the scheduled jobs in the drill project. In the SQL editor:

```sql
select cron.unschedule(jobname) from cron.job where jobname like 'saver-%';
select count(*) as items from public.items;
select count(*) as uploaded_assets from public.assets where state = 'uploaded';
select bucket_id, count(*) from storage.objects group by 1;
```

Write the counts. They must be near the production counts on the backup date. The buckets `originals` and `derived` must exist.

## 3. Copy R2 into the drill project's Storage (T2)

In the drill project, open Project Settings > Storage > S3 Connection (**verify at run time:** the menu name). Enable the S3 connection. Write the endpoint and the region. Create an S3 access key.

Create `drill.env` outside the repository with mode 600 (`install -m 600 /dev/null ~/drill.env`):

```
SUPABASE_URL=https://<drill-ref>.supabase.co
SERVICE_ROLE_KEY=<drill service-role key>
STORAGE_S3_ENDPOINT=<drill S3 endpoint>
STORAGE_S3_REGION=<drill S3 region>
STORAGE_S3_ACCESS_KEY_ID=<drill S3 access key id>
STORAGE_S3_SECRET_ACCESS_KEY=<drill S3 secret>
CLOUDFLARE_ACCOUNT_ID=<account id>
R2_ACCESS_KEY_ID=<read-only drill token id>
R2_SECRET_ACCESS_KEY=<read-only drill token secret>
```

Copy the media:

```
set -a; . ~/drill.env; set +a
uv --directory worker run --locked python -m saver_worker.handlers.maintenance restore-media
```

Progress lines go to stderr. At the end, the command prints a JSON summary for each bucket. Expected: `"exit_code": 0` for `originals` and `derived`, and `transfers` near the object counts from step 2. Write **T2**.

In the worker image instead of `uv`: `docker run --rm --env-file ~/drill.env --entrypoint python saver-worker:local -m saver_worker.handlers.maintenance restore-media`.

`restore-media --dry-run` shows what it will copy and changes nothing. `--bucket originals` copies one bucket.

## 4. Verify the objects (T3)

```
uv --directory worker run --locked python -m saver_worker.handlers.maintenance verify-assets --sample 200
```

For a small library, use `--sample all`: this hashes every object.

Expected output:

- `"ok": true`
- `"missing": []`, `"size_mismatch": []` and `"hash_mismatch": []`
- `"assets"` is the uploaded asset count from step 2. `"sampled"` is 200, or all objects when there are fewer.

The exit code is 0 when `ok` is true. Write **T3**, the counts and the result.

If assets are missing, compare their `created_at` with the mirror time. An asset that was uploaded after the mirror is expected to be missing: write the number in the notes. Any other missing object is a failure of the mirror. Write it in the notes and in `docs/dev-plan/21-decisions-and-risks.md`.

## 5. Open the library from a test build (T4)

The restored users sign in with Google. The drill project has no Google provider, so use the email and password form of a Debug build:

1. In the drill project, go to Authentication > Sign In / Providers > Email and enable the provider.
2. Find your user id: `select id from auth.users where email = '<your email>';`
3. Give the user a temporary password:

   ```
   curl -s -X PUT "$SUPABASE_URL/auth/v1/admin/users/<user id>" \
     -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY" \
     -H "Content-Type: application/json" -d '{"password": "<temporary password>"}'
   ```

4. Open `apple/Saver.xcworkspace` in Xcode. Select the Mac app scheme, then Product > Scheme > Edit Scheme > Run > Arguments. Add these environment variables:
   - `SAVER_SUPABASE_URL`: the drill project URL
   - `SAVER_SUPABASE_ANON_KEY`: the drill project anon key
   - `SAVER_STORE_ROOT`: an empty folder, for example `/tmp/saver-drill` (your real local library is not used)
   - `SAVER_SESSION_STORAGE`: `memory`
5. Run the Debug build. Sign in with the email and the temporary password.

Check:

- The library shows the items. The count is near the item count from step 2.
- Open at least five items of different types (image, product, note, article, bookmark). For each one, the original opens at full size (not only the thumbnail), the note text is there, and the source link, the collection and the tags are there.
- No item shows "Image still arriving" for an asset that `verify-assets` reported present.

Write **T4** (the library is open and checked). Recovery time = T4 − T0.

Google sign-in also works, but it needs more setup: add the drill callback URL to the Google OAuth client, and enable the Google provider in the drill project with the client ID and secret.

## 6. Record and clean up

1. Fill in the results table below and commit it.
2. Delete the drill project: Project Settings > General > Delete project.
3. Delete the read-only R2 token. Delete `~/drill.env` and `/tmp/saver-drill`. Remove the Xcode scheme environment variables.
4. If you added a callback URL to the Google OAuth client, remove it.

## Recover deleted objects

The mirror keeps objects that were deleted or replaced for 30 days, in `saver-mirror-deleted/<date>/`. To copy one night's deleted objects back, use `restore-media --from-deleted <YYYY-MM-DD>`. Run it only when a deletion was a mistake. Then run `verify-assets`.

## Results

| Date | Production ref | Backup used | Mirror date | Items / uploaded assets / objects | `verify-assets` (missing, size, hash, sampled) | Items opened (types) | T0 | T1 | T2 | T3 | T4 | Recovery time | Result | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| | | | | | | | | | | | | | not run | |
