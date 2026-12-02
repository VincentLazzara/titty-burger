# Repository tasks. CI (.github/workflows/ci.yml) calls these same targets.
# Run `make help` for the list.

SHELL := /bin/bash
.SHELLFLAGS := -eu -o pipefail -c
.DEFAULT_GOAL := help

SUPABASE ?= supabase
PY_TOOLS := uv --directory tools run --locked
PY_WORKER := uv --directory worker run --locked
PNPM_EXT := pnpm --filter @saver/extension
PNPM_WEB := pnpm --filter @saver/web
DENO_FUNCTIONS := supabase/functions
SAVERCORE := apple/Packages/SaverCore
APPLE_MAC_DEST ?= platform=macOS,arch=$(shell uname -m),variant=macos
XCTEST_CORE = cd $(SAVERCORE) && xcodebuild test -quiet -scheme SaverCore
# XCTest classes that need the local stack. test-apple skips them; test-apple-scenarios runs them.
APPLE_STACK_TESTS := SaverCoreTests/SyncScenarioTests SaverCoreTests/SupabaseClientTests SaverCoreTests/SessionExpiryTests SaverCoreTests/BlobStoreTests SaverCoreTests/RefreshStackTests SaverCoreTests/ReminderStackTests SaverCoreTests/KeepaStackTests

# pytest exits 5 when it collects no tests. An empty suite passes.
pytest = $(1) pytest $(2) || test $$? -eq 5

.PHONY: help setup apple-gen dev db-start db-stop test lint coverage exclusions \
	test-db test-sync test-tools test-worker test-worker-slow test-deno test-ext test-e2e test-web test-web-e2e \
	test-apple test-apple-scenarios test-apple-mac test-apple-mac-ui worker worker-image release-dry-run

help: ## Show the targets
	@grep -E '^[a-z0-9-]+:.*## ' $(MAKEFILE_LIST) | awk -F ':.*## ' '{printf "  %-22s %s\n", $$1, $$2}'

setup: node_modules apple-gen ## Install Python and Node dependencies, generate the Xcode project
	uv --directory tools sync --locked
	uv --directory worker sync --locked

node_modules: package.json pnpm-lock.yaml pnpm-workspace.yaml extension/package.json web/package.json
	pnpm install --frozen-lockfile
	@touch node_modules

apple-gen: ext-adapters ## Generate apple/Saver.xcodeproj from apple/project.yml (and the adapter bundle the apps copy)
	xcodegen generate --spec apple/project.yml --quiet

# WP-3.1: the Xcode build phase of SaverMac copies this file; AdapterBundleTests read it.
.PHONY: ext-adapters
ext-adapters: node_modules ## Build extension/dist-adapters/adapters.bundle.js
	$(PNPM_EXT) run build:adapters

dev: setup db-start ## Set up and start the local Supabase stack

db-start: ## Start the local Supabase stack if it is not running
	@$(SUPABASE) status >/dev/null 2>&1 || $(SUPABASE) start

db-stop: ## Stop the local Supabase stack
	$(SUPABASE) stop

# User, 2026-11-29: test against a duplicate of the hosted library, not fixtures. Reads hosted only.
.PHONY: prod-copy web-local
prod-copy: db-start ## Copy the hosted library into the local stack (sign-in in .prod-copy/account.txt)
	node tools/prod_copy.mjs

# User, 2026-11-29: "Report a problem" notes, for a bug round without pasting. Reads the local stack.
.PHONY: bugs
bugs: db-start ## Print the open bug notes (tagged bug, not fixed) of the local copy as Markdown
	@node tools/bugs.mjs

LOCAL_WEB_ENV = eval "$$($(SUPABASE) status -o env | sed -n 's/^API_URL=/export SAVER_SUPABASE_URL=/p; s/^ANON_KEY=/export SAVER_SUPABASE_ANON_KEY=/p')"
# Its own port and folder (round 2, 2026-11-29): it held 5175 and web/dist, the default e2e run's,
# so an e2e run beside it failed to start or rebuilt what it served. web/e2e/ports.ts has the port;
# web/e2e/built.ts serves the folder with its own _headers (Vite's preview reads web/dist's).
WEB_LOCAL_PORT ?= 5185
WEB_LOCAL_OUT := ../.prod-copy/web
web-local: db-start node_modules ## Build the web library against the local stack and serve it on http://localhost:5185
	cd web && $(LOCAL_WEB_ENV) && NODE_ENV=production node node_modules/vite/bin/vite.js build --mode e2e \
		--outDir $(WEB_LOCAL_OUT) --emptyOutDir \
		&& node e2e/built.ts $(WEB_LOCAL_OUT) $(WEB_LOCAL_PORT)

SUITES := exclusions coverage test-tools test-worker test-deno test-ext test-db test-sync \
	test-apple test-apple-scenarios test-apple-mac test-e2e test-web test-web-e2e

test: $(SUITES) ## Run every suite (starts the local stack)

lint: node_modules ## Run linters and format checks
	$(PY_TOOLS) ruff check .
	$(PY_TOOLS) ruff format --check .
	$(PY_WORKER) ruff check .
	$(PY_WORKER) ruff format --check .
	$(PNPM_EXT) run lint
	$(PNPM_WEB) run lint
	deno lint --permit-no-files $(DENO_FUNCTIONS)
	deno fmt --check --permit-no-files --prose-wrap=preserve $(DENO_FUNCTIONS)

coverage: ## Check that the dev plan covers the spec
	python3 tools/coverage.py

exclusions: ## Check UI strings for excluded-feature terms (TEST-22)
	python3 tools/exclusions_check.py

test-db: db-start ## pgTAP: supabase/tests/*.test.sql (tools/fixtures mounted for fixture cases)
	$(SUPABASE) test db supabase/tests tools/fixtures

test-sync: db-start node_modules ## Scenario drivers: Python (tools/syncsim) and TypeScript
	$(call pytest,$(PY_TOOLS),syncsim)
	$(PNPM_EXT) exec vitest run sync-scenarios

test-tools: ## pytest: tools/tests
	$(call pytest,$(PY_TOOLS),tests)

test-worker: db-start ## pytest: worker/tests (jobs tests use the local stack)
	$(call pytest,$(PY_WORKER),tests)

test-worker-slow: ## pytest -m slow: transcribe on small public media (network, ffmpeg, Whisper model)
	$(PY_WORKER) pytest -m slow tests/transcribe

worker: db-start ## Run the worker on this machine against the local stack
	@export $$($(SUPABASE) status -o env | grep -E '^(API_URL|SERVICE_ROLE_KEY)=' | tr -d '"' \
		| sed 's/^API_URL=/SUPABASE_URL=/'); \
	$(PY_WORKER) python -m saver_worker

worker-image: ## Build the worker Docker image (worker/Dockerfile)
	docker build -t saver-worker:local worker

test-deno: ## Deno tests: supabase/functions/<name>/*_test.ts
	deno test --permit-no-files --ignore=$(DENO_FUNCTIONS)/reader $(DENO_FUNCTIONS)
	@# reader imports npm packages (its deno.json): run with that config, not the root package.json.
	deno test --permit-no-files --config $(DENO_FUNCTIONS)/reader/deno.json $(DENO_FUNCTIONS)/reader

test-ext: db-start node_modules ## vitest: extension/src/**/*.test.ts (blob tests use the local stack)
	$(PNPM_EXT) run test

test-e2e: db-start node_modules ## Puppeteer over WebDriver BiDi in Firefox: extension/e2e/*.spec.ts (sign-in tests use the local stack)
	$(PNPM_EXT) run test:e2e

test-web: node_modules ## vitest: web/src/**/*.test.ts (the web library, ADR-0012; session tests use the local stack)
	$(PNPM_WEB) run test

test-web-e2e: db-start node_modules ## Puppeteer in Firefox (WebDriver BiDi) and Chrome (CDP; CHROME_PATH): web/e2e/*.spec.ts against a built web/dist and the local stack
	$(PNPM_WEB) run test:e2e

.PHONY: web-build
web-build: node_modules ## Build the web library into web/dist (ADR-0012; Supabase URL and key as for the extension)
	$(PNPM_WEB) run build

test-apple: ext-adapters ## XCTest: SaverCore on macOS, without the local stack
	$(XCTEST_CORE) -destination '$(APPLE_MAC_DEST)' $(APPLE_STACK_TESTS:%=-skip-testing:%)

test-apple-scenarios: db-start ## XCTest: APPLE_STACK_TESTS against the local stack
	$(XCTEST_CORE) -destination '$(APPLE_MAC_DEST)' $(APPLE_STACK_TESTS:%=-only-testing:%)

# APPLE_DERIVED_DATA: optional -derivedDataPath, so parallel builds do not share one.
# SaverMac tests take the stack URL and anon key from `supabase status` (TEST_RUNNER_ variables).
SAVERMAC_TEST = @export $$($(SUPABASE) status -o env | grep -E '^(API_URL|ANON_KEY|SERVICE_ROLE_KEY)=' | tr -d '"' \
		| sed 's/^API_URL=/TEST_RUNNER_SUPABASE_URL=/; s/^ANON_KEY=/TEST_RUNNER_SUPABASE_ANON_KEY=/; s/^SERVICE_ROLE_KEY=/TEST_RUNNER_SUPABASE_SERVICE_ROLE_KEY=/'); \
	cd apple && xcodebuild test -quiet -workspace Saver.xcworkspace -scheme SaverMac -destination '$(APPLE_MAC_DEST)' \
		$(if $(APPLE_DERIVED_DATA),-derivedDataPath $(APPLE_DERIVED_DATA))

test-apple-mac: db-start apple-gen ## XCTest: SaverMacTests (ImageArrivingTests; MacM1FlowTests uses the local stack)
	$(SAVERMAC_TEST) -only-testing:SaverMacTests

# Not in SUITES: XCUITest on macOS needs Automation Mode, which needs the user once
# (`sudo automationmodetool enable-automationmode-without-authentication`). Without it the run hangs.
test-apple-mac-ui: db-start apple-gen ## XCUITest: SaverMacUITests (MacM1UITests) against the local stack; needs Automation Mode
	@if automationmodetool | grep -q "requires user authentication"; then \
		echo "Run 'sudo automationmodetool enable-automationmode-without-authentication' once, then retry."; exit 1; fi
	$(SAVERMAC_TEST) -only-testing:SaverMacUITests

# WP-5.2: every release pipeline up to the point before upload. Not in SUITES (it archives both apps).
.PHONY: release-dry-run
release-dry-run: node_modules ## Run each release pipeline up to the point before upload (needs no credentials)
	bash -n scripts/release-lib.sh scripts/release-mac.sh scripts/release-supabase.sh \
		scripts/ci-import-signing.sh scripts/hosted-bootstrap.sh worker/deploy/deploy.sh worker/deploy/heartbeat-ping.sh
	$(PNPM_EXT) run release --dry-run
	$(PNPM_WEB) run build
	scripts/release-mac.sh --dry-run

# Hosted project bootstrap (docs/ops/supabase-setup.md, "Scripted bootstrap"). Reads .env.local.
# BOOTSTRAP_ARGS: --dry-run prints the steps; --local targets the local stack (creates the user only).
.PHONY: hosted-bootstrap
hosted-bootstrap: ## Link, push migrations, deploy functions, set auth and the user on the hosted project
	scripts/hosted-bootstrap.sh $(BOOTSTRAP_ARGS)
