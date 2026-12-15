# Installing Workbench: in depth

Every detail of what the [Installing Workbench guide](../install.md) shows step by step.

What Workbench needs, how to install it as a service on Linux or macOS, and what moves when an install of codebrowse becomes Workbench. Then open it, add a project, and see [Your setup](setup.md) to wire in your tracker, your ticket tool and your skills.

## Requirements

Linux with systemd (user services), or macOS with launchd. Workbench itself needs Go, git, make and gopls; every other package turns features on, and what needs a package you don't have stays off.

Install them in this order: on macOS Homebrew first, as most rows use it.

| Package | What it's for | macOS | Linux (Debian, Ubuntu) | Check |
| --- | --- | --- | --- | --- |
| Homebrew (macOS) | installing the rest | `/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"`, then the `eval "$(/opt/homebrew/bin/brew shellenv)"` line it prints, in `~/.zprofile` | not needed | `brew --version` |
| Command Line Tools (git, make) | building and installing; on Linux, install git and make yourself | `xcode-select --install` | `sudo apt install git make` | `git --version && make --version` |
| Go 1.25+ | building Workbench | `brew install go` | the archive from [go.dev/dl](https://go.dev/dl/) (distributions often ship an older Go): `sudo rm -rf /usr/local/go && sudo tar -C /usr/local -xzf go<version>.linux-<arch>.tar.gz`, then `export PATH=$PATH:/usr/local/go/bin:$HOME/go/bin` in `~/.profile` | `go version` |
| gopls | go to definition, usages, hints, diagnostics | `go install golang.org/x/tools/gopls@latest` | the same | `command -v gopls \|\| ls ~/go/bin/gopls` |
| tmux | the terminals, ticket sessions, Remote Control | `brew install tmux` | `sudo apt install tmux` | `tmux -V` |
| Claude Code | the Agent tab, ticket sessions, walkthroughs, Ask a Question, Run Reviewer | `curl -fsSL https://claude.ai/install.sh \| bash`, then run `claude` once to sign in | the same | `claude --version` |
| gh, signed in | everything GitHub: PRs, CI, the PR inbox, the PRs tab, review spaces | `brew install gh`, then `gh auth login` | [cli.github.com](https://cli.github.com/), then `gh auth login` | `gh auth status` |
| twg, signed in | everything Jira: the To Do lane, issue details, status walks | Atlassian's TWG CLI, from wherever your organization gets it (ask your Atlassian admin; tested with twg 1.3.8), then `twg login` (or `twg setup`) | the same | `twg whoami` |
| Codex (optional) | the Agent tab's Codex chats | Node.js (the row below), then `npm install -g @openai/codex`, then run `codex` once to sign in | the same | `codex --version` |
| A ticket tool | the Board of tickets, ticket sessions, workspaces, review rounds, approvals | the ticket plugin, `claude plugin install ticket@workbench` ([Install the ticket plugin](setup.md#install-the-ticket-plugin)), or yours ([The ticket tool](setup.md#the-ticket-tool)) | the same | `ticket board`, or `<ticket_cli> board` |
| Node.js with npm, and Chrome (optional) | installing Codex; `make test`'s frontend and browser tests | `brew install node` | `sudo apt install nodejs npm` | `node --version && npm --version` |

Workbench runs these programs through your login shell, so each must be on your **login** PATH (`~/.zprofile` for zsh, `~/.profile` or `~/.bash_profile` for bash); Workbench adds `~/go/bin` itself.

- `twg` is Atlassian's command-line tool for Jira, which keeps its own sign-in to your site; Workbench is tested with twg 1.3.8. Install it as Atlassian says, sign it in, and put it on your login PATH, or point `twg_cli` at it. Workbench looks for `twg` and `gh` with your login shell (`login_shell`, else `$SHELL`) as `<shell> -l`, which reads the shell's login files but not, for zsh, `~/.zshrc`: a tool your terminal finds through a file of that kind only needs its folder on the login PATH too. When it does not find one, the start's log says so, naming the shell it looked with.

## Install

Clone the repository and install:

```sh
git clone https://github.com/svadlamudi/workbench
cd workbench
make install    # builds, installs ~/.local/bin/workbench, enables + starts the service (systemd user service, or launchd agent on macOS)
make password   # prints the generated login password
```

`make install` puts `workbench` in `~/.local/bin` and doesn't change your PATH. Add it to your login PATH, `export PATH="$HOME/.local/bin:$PATH"` in `~/.zprofile` or `~/.profile`, to run `workbench tour` and the other commands by name; until then, call it as `~/.local/bin/workbench`.

Then open http://127.0.0.1:7878 and add a project. To wire in your tracker, your ticket tool and your skills, see [Your setup: the profile](setup.md#your-setup-the-profile).

For the Board of tickets and ticket sessions, you need a ticket tool: see [The ticket tool](setup.md#the-ticket-tool). Skills are optional; Workbench types its built-in prompts without them.

On macOS, `make install` runs Workbench as a launchd agent. If one in `~/Library/LaunchAgents` already runs `~/.local/bin/workbench`, it keeps that agent and its settings, whatever its name. Otherwise it writes `install/workbench.plist` there as `local.workbench.plist`, which logs to `~/Library/Logs/workbench.log`.

Without systemd or launchd, `make build` builds `./workbench`: put it on your PATH and run it directly.

To keep the systemd service running after you log out of the machine, enable lingering: `loginctl enable-linger $USER`.

Other targets: `make restart` rebuilds and restarts, `make logs` follows the journal (on macOS, the agent's log), and `make uninstall` removes the binary and the unit or agent. Uninstall leaves the config in place.

## Renamed from codebrowse

Workbench was called codebrowse. Renaming an install moves these, and may leave the old names behind as symlinks to the new ones:

| What | Before | Now |
|---|---|---|
| Binary | `~/.local/bin/codebrowse` | `~/.local/bin/workbench` |
| Config | `~/.config/codebrowse/` | `~/.config/workbench/` |
| Cache | `~/.cache/codebrowse/` | `~/.cache/workbench/` |
| macOS LaunchAgent | `com.github.binwiederhier.codebrowse` | a LaunchAgent of your own (any label, e.g. `com.example.workbench`, in `~/Library/LaunchAgents/com.example.workbench.plist`) |
| Its log | `~/Library/Logs/codebrowse.log` | wherever your LaunchAgent writes it, e.g. `~/Library/Logs/workbench.log` |
| systemd unit | `codebrowse.service` | `workbench.service` |

Workbench never moves the config itself: started on the default config path while only `~/.config/codebrowse/config.json` exists, it stops and says to move the folder (`mv ~/.config/codebrowse ~/.config/workbench`). A `jira_rest.keychain` item keeps the name it has.

On Linux, stop the old service and move its folders by hand, then install:

```sh
systemctl --user disable --now codebrowse
mv ~/.config/codebrowse ~/.config/workbench
mv ~/.cache/codebrowse ~/.cache/workbench    # when it exists
make install
```

`make install` refuses while `~/.config/codebrowse/config.json` is left behind and there is no `~/.config/workbench`; once the config has moved, it stops and removes `codebrowse.service` and `~/.local/bin/codebrowse` before it starts `workbench.service`.

Three things carry over by themselves:

- **Terminals.** Without `tmux_socket` in the config, the terminals' tmux server is on the socket `workbench`. A start that finds a server still answering on the old socket, `codebrowse`, keeps using it, so that the terminals running there keep working, and so does a start that could not ask that server; it logs which socket it took and why. The first start after they all ended takes `workbench`.
- **Sign-in.** The session cookie is `workbench`. A valid `codebrowse` cookie still signs you in and is issued again under the new name, so the rename sends nobody to the login page.
- **Ask spaces.** A space made before the rename, marked `.codebrowse-askspace.json`, its PR's head in the clone as `refs/codebrowse/pr/<n>`, is a space all the same: its walkthroughs run no git, its changes are compared with its fork, and Clean Up Space counts that ref as holding the head and removes it. Opening the space again marks it `.workbench-askspace.json`.
