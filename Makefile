# Shortcuts for the GitLab Pipelines extension. Run `make` to list them.

VERSION = $(shell node -p "require('./package.json').version")
VSIX = gitlab-pipelines-multi-$(VERSION).vsix
NODE_TS = node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON

.DEFAULT_GOAL := help
.PHONY: help install update bump-patch bump-minor bump-major deps dev build typecheck lint test check package clean

help: ## List the targets
	@awk 'BEGIN { FS = ":.*## " } /^[a-z-]+:.*## / { printf "  make %-11s %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

# --- Install and update the extension -------------------------------------

install: package ## Build the .vsix for the current version and install it into VS Code
	@code --install-extension $(VSIX) --force
	@echo "Installed $(VSIX). Reload VS Code (Developer: Reload Window) to use it."

update: ## Pull the latest code, then build and install it
	git pull --ff-only
	pnpm install --frozen-lockfile
	@$(MAKE) --no-print-directory install

# --- Version ---------------------------------------------------------------

bump-patch: ## Bump the patch version and add a CHANGELOG entry: make bump-patch m="what changed"
	@$(NODE_TS) scripts/bump.ts patch "$(m)"

bump-minor: ## Bump the minor version and add a CHANGELOG entry: make bump-minor m="what changed"
	@$(NODE_TS) scripts/bump.ts minor "$(m)"

bump-major: ## Bump the major version and add a CHANGELOG entry: make bump-major m="what changed"
	@$(NODE_TS) scripts/bump.ts major "$(m)"

# --- Development -----------------------------------------------------------

deps: ## Install dependencies
	pnpm install

# First-use install: targets that need dependencies list this after `|`, so a missing
# node_modules is installed once and an existing one is never re-checked. After changing
# package.json or pnpm-lock.yaml, run `make deps`.
node_modules:
	pnpm install

dev: | node_modules ## Rebuild on every change (then press F5 in VS Code)
	pnpm watch

build: | node_modules ## Development build into dist/
	pnpm build

typecheck: | node_modules ## Type-check
	pnpm typecheck

lint: | node_modules ## Lint with Oxlint, including type-aware rules
	pnpm lint

test: | node_modules ## Unit and acceptance tests
	pnpm test

check: | node_modules ## Type-check, lint, then test
	pnpm check

package: | node_modules ## Build gitlab-pipelines-multi-<version>.vsix (older .vsix files are removed first)
	rm -f gitlab-pipelines-multi-*.vsix
	pnpm package < /dev/null

clean: ## Remove build output
	rm -rf dist gitlab-pipelines-multi-*.vsix

