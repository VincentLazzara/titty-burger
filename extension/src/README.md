# Extension source

Planned directories: `background/`, `content/`, `panel/`, `popup/`, `options/`, `picker/`, `acquire/`, `adapters/`, `blob/`, `sync/`, `_locales/`, and the file `status.ts`. See `docs/dev-plan/01-architecture.md`.

`sync/` is the sync engine (one IndexedDB database per account, `Install` for accounts and sign-in); `sync/testing/` holds test-only helpers (the scenario driver, the worker simulation, stack access). `status.ts` is the status derivation.

Put unit tests next to the code as `<name>.test.ts`. Put all UI strings in `_locales/en/messages.json`.
