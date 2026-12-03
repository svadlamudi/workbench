BIN := $(HOME)/.local/bin/workbench
UNIT := $(HOME)/.config/systemd/user/workbench.service
CONFIG := $(HOME)/.config/workbench
CACHE := $(HOME)/.cache/workbench
# The install of before the rename to Workbench: install retires it once its config has moved.
legacyName := codebrowse
LEGACY_BIN := $(HOME)/.local/bin/$(legacyName)
LEGACY_UNIT := $(HOME)/.config/systemd/user/$(legacyName).service
LEGACY_CONFIG := $(HOME)/.config/$(legacyName)
LEGACY_CACHE := $(HOME)/.cache/$(legacyName)
RETIRE_LEGACY := if [ -e $(LEGACY_UNIT) ]; then systemctl --user disable --now $(legacyName); rm -f $(LEGACY_UNIT) $(LEGACY_BIN); fi

# START_SERVICE, STOP_SERVICE and LOGS run Workbench as a launchd agent on macOS and as a systemd user
# service elsewhere.
ifeq ($(shell uname -s),Darwin)
LAUNCH_AGENTS := $(HOME)/Library/LaunchAgents
# PLIST is the agent that already runs $(BIN), whatever its name, and is kept as it is; else
# install/workbench.plist is written as local.workbench.
PLIST := $(or $(shell grep -lF '<string>$(BIN)</string>' $(LAUNCH_AGENTS)/*.plist 2>/dev/null | head -1),$(LAUNCH_AGENTS)/local.workbench.plist)
plistValue = $(if $(wildcard $(PLIST)),$(shell /usr/libexec/PlistBuddy -c 'Print :$(1)' $(PLIST) 2>/dev/null))
LABEL := $(or $(call plistValue,Label),local.workbench)
LOG := $(or $(call plistValue,StandardOutPath),$(HOME)/Library/Logs/workbench.log)
AGENT := gui/$(shell id -u)/$(LABEL)
define START_SERVICE
mkdir -p $(LAUNCH_AGENTS) $(dir $(LOG))
@[ -e $(PLIST) ] || sed -e 's|@LABEL@|$(LABEL)|' -e 's|@BIN@|$(BIN)|' -e 's|@LOG@|$(LOG)|' -e 's|@HOME@|$(HOME)|g' install/workbench.plist > $(PLIST)
launchctl print $(AGENT) >/dev/null 2>&1 || launchctl bootstrap gui/$$(id -u) $(PLIST)
launchctl kickstart -k $(AGENT)
@sleep 1
@launchctl print $(AGENT) | grep -q 'state = running' || { echo "Workbench did not start:"; tail -n 20 $(LOG); exit 1; }
endef
define STOP_SERVICE
-launchctl bootout $(AGENT)
rm -f $(PLIST)
endef
LOGS := tail -f $(LOG)
else
define START_SERVICE
mkdir -p $(dir $(UNIT))
$(RETIRE_LEGACY)
cp install/workbench.service $(UNIT)
systemctl --user daemon-reload
systemctl --user enable workbench
systemctl --user restart workbench
@sleep 1
@systemctl --user is-active --quiet workbench || { echo "Workbench did not start:"; journalctl --user -u workbench -n 20 --no-pager; exit 1; }
endef
define STOP_SERVICE
-systemctl --user disable --now workbench
$(RETIRE_LEGACY)
rm -f $(UNIT)
systemctl --user daemon-reload
endef
LOGS := journalctl --user -u workbench -f
endif

.PHONY: build test test-web leakcheck hooks check-deps check-moved install uninstall restart logs password

build:
	go build -o workbench .

# HAS_CHROME finds the Chrome the browser tests run in: $CHROME, else macOS's, else google-chrome or
# chromium on PATH, by either name (test/browser/run.mjs takes the same).
HAS_CHROME := [ -n "$$CHROME" ] || [ -x "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ] || (for c in google-chrome google-chrome-stable chromium chromium-browser; do command -v $$c >/dev/null 2>&1 && exit 0; done; exit 1)

# LEAKCHECK is the leak guard's deny-list folder (deny.txt, exclude.txt, images-reviewed.txt; see
# tools/leakcheck), kept outside the repo: $WORKBENCH_DENYLIST, else ~/.config/workbench/leakcheck.
# make test runs the guard only where it exists.
LEAKCHECK := $(or $(WORKBENCH_DENYLIST),$(CONFIG)/leakcheck)

test:
	@if [ -e "$(LEAKCHECK)" ]; then $(MAKE) --no-print-directory leakcheck; else echo "leakcheck: no deny-list in $(LEAKCHECK), skipped"; fi
	go vet ./...
	go test ./...
	for f in web/*.js; do node --check $$f || exit 1; done
	node --test test/*.test.js
	@if $(HAS_CHROME); then $(MAKE) --no-print-directory test-web; else echo "test-web: no Chrome found, skipped"; fi

# test-web runs the browser tests in headless Chrome (test/browser/): the comments on documents, the
# PRs tab's head and Ready for review, the Agent tab's writes to Jira and GitHub, the Walkthrough
# tab following a run another started, the confirmation dialog and the Terminal tab's Close dialog.
test-web:
	node test/browser/run.mjs

# leakcheck checks every file of the tree against the deny-list (tools/leakcheck).
leakcheck:
	go run ./tools/leakcheck tree -denylist "$(LEAKCHECK)"

# hooks makes git run the leak guard on every commit a push would add (.githooks/pre-push).
hooks:
	chmod +x .githooks/pre-push
	git config core.hooksPath .githooks

check-deps:
	@command -v go >/dev/null || { echo "go is not installed (need Go 1.25+)"; exit 1; }
	@command -v git >/dev/null || { echo "git is not installed"; exit 1; }
	@command -v gopls >/dev/null || test -x $(HOME)/go/bin/gopls || { echo "gopls not found; install with: go install golang.org/x/tools/gopls@latest"; exit 1; }

check-moved:
	@if [ -e $(LEGACY_CONFIG)/config.json ] && [ ! -e $(CONFIG) ]; then \
		echo "$(LEGACY_CONFIG) holds the config of before the rename to Workbench. Stop that install and move its folders, then install again:"; \
		echo "  systemctl --user disable --now $(legacyName)"; \
		echo "  mv $(LEGACY_CONFIG) $(CONFIG)"; \
		if [ -d $(LEGACY_CACHE) ]; then echo "  mv $(LEGACY_CACHE) $(CACHE)"; fi; \
		exit 1; \
	fi

# install checks the config and the profile with the new binary before it replaces the running one,
# so that a problem in them never leaves the service restarting in a loop, and says it runs only once
# it does. The new binary is renamed over the old one rather than written into it: macOS kills a
# running process whose signed file changes under it.
install: check-deps check-moved build
	@./workbench -check-config || { echo "fix the problems above, then run make install again"; exit 1; }
	mkdir -p $(dir $(BIN))
	install -m 755 workbench $(BIN).new
	mv -f $(BIN).new $(BIN)
	$(START_SERVICE)
	@echo "Workbench is running: $$(grep -o '"listen": *"[^"]*"' $(CONFIG)/config.json)"
	@echo "password: $$($(BIN) -print-password)"

uninstall:
	$(STOP_SERVICE)
	rm -f $(BIN)

restart: install

logs:
	$(LOGS)

password:
	@$(BIN) -print-password
