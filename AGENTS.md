# Agents

Read `docs/agent-brief.md` before you change this repository. It gives the sources of truth, the work package (WP) process, the product rules and the engineering rules.

Track work in `docs/dev-plan/progress.md`. Run `make test` and `make coverage` before you mark a WP `done`.

## Test commands

| Suite | Command | Location |
| --- | --- | --- |
| pgTAP | `make test-db` | `supabase/tests/*.test.sql` |
| Scenario drivers | `make test-sync` | `tools/syncsim/`, `extension/` |
| Worker | `make test-worker` | `worker/tests/` |
| Python tools | `make test-tools` | `tools/tests/` |
| Edge Functions | `make test-deno` | `supabase/functions/<name>/*_test.ts` |
| Extension unit | `make test-ext` | `extension/src/**/*.test.ts` |
| Extension e2e | `make test-e2e` | `extension/e2e/*.spec.ts` |
| Web library unit | `make test-web` | `web/src/**/*.test.ts` |
| Web library e2e | `make test-web-e2e` | `web/e2e/*.spec.ts` |
| SaverCore | `make test-apple` | `apple/Packages/SaverCore/Tests/` |
| SaverCore with the local stack | `make test-apple-scenarios` | classes in `APPLE_STACK_TESTS` (`Makefile`) |
| Excluded features | `make exclusions` | `tools/exclusions_check.py` |
| Plan coverage | `make coverage` | `tools/coverage.py` |

CI (`.github/workflows/ci.yml`) calls the same `make` targets. When you add a suite, add it to a `make` target. Do not add test commands only to CI.
