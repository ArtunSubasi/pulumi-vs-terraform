# Demo helpers. Run `make` for the list.
# Filter showcases with ONLY, e.g.  make check ONLY="02 05"

SHELL := bash
export ONLY

.PHONY: help prep reset check

help:
	@echo "make prep        Pre-cache providers, npm deps, Pulumi plugins + template (needs network once)"
	@echo "make reset       Wipe all state, .terraform/, workspaces, stacks, generated files"
	@echo "make check       Run every project end to end (apply, tests, destroy). Needs a clean state"
	@echo ""
	@echo "Filter with ONLY, e.g.  make check ONLY=\"02 05\""

prep:
	@scripts/prep.sh

reset:
	@scripts/reset.sh

check:
	@scripts/check.sh
