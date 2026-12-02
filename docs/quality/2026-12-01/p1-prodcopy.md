# p1-prodcopy: one writer at a time on the prod copy

Package of the round 3 plan (`docs/quality/2026-12-01-feedback.md`, bug P1). Built in the working tree. Not committed. Evidence logs: `/private/tmp/claude-501/saver-e2e/r3-p1-prodcopy-logs/`.

Acceptance, in the plan's words: the prod copy "changes only when one named run changes it, and it never loses items."

## 1. Who changed the copy at 07:20:49 and 07:23:50 UTC

**Root cause.** Round 2's harness agent did it, with a scratch spec, not with the journeys.

- Its `JOURNEYS_PROD=1` run ran from 07:11:28 to 07:16:22 UTC (`r2-harness-logs/journeys-prod-1.log`). Journey 6 failed after "Move into notebook" and before its ⌘Z.
- That left two notebook rows and three notes ("Garage", "Tools", "Closet") on the Organization page. The nine moved lines stayed deleted.
- To put that back, the agent wrote `web/e2e/zz_r2_restore_prod.spec.ts` (`R2_RESTORE=1`) and ran it twice. Its transcript is workflow `wf_d57e3324-d78`, `fix:harness`, `agent-aafe7531573befcdb.jsonl`.
  - 07:19:47 to 07:20:50: it wrote the nine lines again under new ids. It deleted the notebooks' places and memberships, then the two notebook rows. It purged the three notes with `account.purge`.
  - 07:21:31 to 07:23:53: the first pass had put the lines out of order among tied sort keys. It wrote them again and deleted the first pass's rows. Then it deleted the scratch spec.
- No journeys run in the round 2 logs falls between 07:16:22 and 07:30:26 UTC.
- The sweep counted 4 purged items. Three were these notes. The agent's own read at 07:20:56 shows a fourth note from that hour in Trash, not purged. Which run purged it later is not recorded.

**What was lost.** Nothing the user made. The purged notes were pages the failed journey had made. The user's nine lines came back under new ids, in their first order.

**Why nothing recorded it.** Nothing asked a writer to say who it was. The scratch spec read `.prod-copy/account.txt` the way `web_journeys` does, and wrote through the sync engine as the user. The sweep was only reading, and it had no way to know.

## 2. The lock

**Change.** New `web/e2e/prod_lock.ts`, taken in `web/e2e/global_setup.ts` and in `tools/prod_copy.mjs`.

- A run that writes the copy takes `.prod-copy/LOCK`. That is `JOURNEYS_PROD=1`, a probe that declares `PROD_WRITE=1`, or `make prod-copy`. The lock holds the pid, the agent label (`PROD_AGENT`, else `E2E_OUT`'s folder name), the reason, the start time and the command.
- A second writer is refused. The message names the holder.
- A `LOOK=1` run takes a place in `.prod-copy/readers/`. It is refused while a writer holds the lock.
- A writer is also refused while a `LOOK=1` run looks. That is the order P1 happened in: the sweep started first, the restore second.
- A lock or a place whose process is gone is stale. The next run takes it over and logs whose it was.
- The lock file appears whole (written aside, then linked), so two runs that start at once can't both win.
- Every write run appends a `take` line to `.prod-copy/writes.log`, and a `free` line when it lets go. A run that crashes lets go on exit; a killed one leaves a stale lock.
- `PROD_COPY_DIR` moves the copy's directory (sign-in, lock, places, log). Tests use temporary ones.
- `prodAccount()` hands out the copy's sign-in only to a run that declared itself and holds its lock or place. `look-prod-copy.spec.ts` now reads the sign-in through it.
- `make prod-copy` takes the lock before it reads anything. Node imports `prod_lock.ts` directly (type stripping, Node 26).

## 3. Nothing the copy held is purged

**Change.** A write run snapshots the copy's unpurged items when it takes the lock (`global_setup.ts`). At the end it lists the items purged since then. If any was there before the run, the run fails and the log's `free` line names the ids. Items the run made and purged itself are allowed and counted (`purgedOwn`).

**The path that purged** was the scratch spec. It is gone. No spec in the tree calls `account.purge` on the copy.

**Not done as the plan put it.** The plan says "journeys move to Trash only". `web_journeys.spec.ts` still deletes for good, from Trash, the items the journeys made (`putAway`). That file belongs to `a1-page`, and the integration run is changing its cleanup, so I left it. The guard still holds the promise "never loses items": the journeys may purge only what they made in the same run. See Open.

## Tests

- **`vitest:e2e_prod_lock`** (new, 14 tests, `web/src/e2e_prod_lock.test.ts`):
  - a second writer is refused and the message names the first;
  - a writer held by another live process (a real child process) is refused, and taken over once that process is killed;
  - a stale lock (dead pid) is taken over, and the log says whose it was;
  - of 6 processes that start at once, exactly 1 takes the lock;
  - a run releases only its own lock;
  - `LOOK=1` is refused while a writer holds the lock, and looks once it lets go;
  - a writer is refused while a `LOOK=1` run looks, and leaves no lock behind;
  - a `LOOK=1` place whose process is gone is ignored and removed;
  - the log gets a line per write run (who, why, when, the command), and a `free` line;
  - the `free` line records what a run purged;
  - `lostItems` lists the items the copy held, not the ones the run made;
  - the mode comes from the env;
  - the sign-in goes only to a declared run that holds its lock or place;
  - `make prod-copy` (a copy of the script in a tree with no `.env.local`) is refused while a writer holds the lock, and otherwise takes the lock and lets go when it stops.
  - Red, in a worktree of snapshot `ffa1c5b`: the file fails (no `prod_lock` module) (`unit-red.log`). With only `prod_lock.ts` copied in, 1 failed and 13 passed: the old `prod_copy.mjs` read `.env.local` while a writer held the lock (`unit-red-prodcopy-script.log`). Green: 14 passed (`unit-green.log`).
- **One real journeys run with a LOOK run starting during it.** `e2e:web_journeys` in seed mode, declared a writer (`PROD_WRITE=1`, `PROD_AGENT=p1-journeys`, a temporary `PROD_COPY_DIR`), port 5571.
  - Green: the lock appeared at once. 20 s after the library was served, a `LOOK=1` run of `look-prod-copy.spec.ts` was refused at setup: "The prod copy is being written: PROD_WRITE=1 by p1-journeys (pid 44022) since 2026-12-02T01:21:02.246Z…" (`look-refused-green.log`). A second declared writer was refused too (`second-writer-green.log`). The log got one `take` and one `free` line, and the lock was gone after (`copy-green/writes.log`).
  - Red, the same in the snapshot worktree: the LOOK run started, signed in and took its screenshot while the journeys ran (`look-red.log`, `look-red/shots/home-1440.png`). No lock and no log appeared.
  - The red LOOK run signed in as a throwaway user, not the copy. The user is deleted.
- **The purge guard, with a throwaway user as the copy** (scratch specs, deleted). A `PROD_WRITE=1` run purged one of the user's three items and one note it made itself.
  - Green: the run's tests passed, then its teardown failed it, naming the one item the copy held (`probe-green.log`; the message's plural was fixed after that run). The `free` line: `lost` with that one id, `purgedOwn: 1`.
  - Red (snapshot): the same run passed, with nothing logged (`probe-red.log`).
- **Neighbours.** `vitest:e2e_ports`, `vitest:e2e_gestures`, `vitest:lint` and `vitest:e2e_prod_lock`: 99 passed. `e2e:web_cutouts` in seed mode: 5 passed, and no lock, place or log appeared in `.prod-copy/` (`seed-mode-cutouts.log`).
- **`e2e:web_journeys` in seed mode**: 11 passed and 2 failed in both trees: journey 6 at `putAway`'s "Delete now" step, and the final library check (the notes left in Trash). Same tests before and after this package, so not from it (`journeys-writer-green.log`, `journeys-writer-red.log`).
- `tsc --noEmit`: no errors in these files. Two errors elsewhere belong to other packages' work in progress (`web_pixel_grid.spec.ts`, `Tile.tsx`). eslint and prettier: clean on the changed files.

## How verified

- Harness work, no UI, so no browser or DPR checks. The journeys and LOOK runs ran in headless Firefox through the harness.
- Data: temporary copy directories and throwaway users only. I never wrote the real copy and never ran journeys in prod mode: the integration run was using the copy. I never ran `make prod-copy`.
- The lock was tested across real processes, not only in one.

## How it slipped through

- The copy is one database that several agents write at once. Round 2 added `JOURNEYS_PROD=1` and taught the journeys to put back what they change. It added nothing to say who was writing.
- A purge can't be put back, but nothing checked for one.
- The way in was a file read (`account.txt`), so any scratch spec could write the copy without saying so.
- The sweep that noticed was read-only, and nothing let it tell writers to wait.

## Sweep

- `web_journeys.spec.ts:240` reads `.prod-copy/account.txt` directly. It should call `prodAccount()`. Owner: `a1-page`.
- `web_journeys.spec.ts` `putAway` (about lines 470–520) deletes for good what the journeys made. The guard allows that. The plan says Trash only. Owner: `a1-page`, with the integration run's cleanup change.
- `web_page_notebook.spec.ts` and `web_notebook.spec.ts` use `LOOK=1` for screenshots on the seed. They now take a `LOOK=1` place too, so they wait out a prod writer. Harmless.
- `tools/bugs.mjs` reads the copy without a place. It only reads.
- Writes by hand (psql, clicks in `make web-local`) don't take the lock.
- The integration worktree (`/private/tmp/claude-501/saver-r2-int`) has its own `global_setup.ts`. Its prod runs take no lock until it merges.
- No other spec or tool purges on the copy.

## Records

- `progress.md`: a row for WP-10.82 (proposed id; `records` assigns it): `p1-prodcopy`, `in_review` until the merged-tree run in Open. Evidence: `vitest:e2e_prod_lock` (14), and the journeys + LOOK run above.
- `22-phase-10.md`, the WP-10.82 section: as built above, with the deviation in section 3.
- `docs/agent-brief.md` (owned by `guards`), Definition of done, "The user's task on real-shaped data". Add: "A run that writes the prod copy declares itself: `JOURNEYS_PROD=1` or `PROD_WRITE=1`, with `PROD_AGENT=<name>`. It takes `.prod-copy/LOCK`, and `LOOK=1` waits it out. A write never purges what the copy held. `.prod-copy/writes.log` says who wrote when."
- `20-acceptance-matrix.md`: if the plan's "Data" row gets a TEST id, its evidence is `vitest:e2e_prod_lock`.
- `21-decisions-and-risks.md`: the risk "the prod copy is shared by parallel agents" is now mitigated by the lock, the log and the purge guard.
- `Makefile` help for `prod-copy` (optional): "refused while the copy is locked".

## Open

- Run once on the merged tree: `make prod-copy`, then `JOURNEYS_PROD=1 PROD_AGENT=records` journeys, with a `LOOK=1` run started during them (it should be refused). Then read `.prod-copy/writes.log`. I could not run it: the integration run was using the copy.
- `web_journeys`: read the sign-in through `prodAccount()`. Decide with `a1-page` whether the journeys keep purging what they made (the guard allows it) or leave it in Trash (the plan), and if Trash, keep those items out of the final check.
- `web_journeys` journey 6 and the final check fail in seed mode in both trees, at `putAway`'s "Delete now" step. In the snapshot the card was "still moving". In the tree the menu item never appeared.
- If a dead writer's pid is reused, its stale lock looks live. The refusal names the pid, so a person can remove `.prod-copy/LOCK`.
