# Installing Workbench

Install Workbench as a service, sign in and add a project. [In depth](in-depth/install.md) has every detail.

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

Each must be on your **login** PATH (`~/.zprofile` for zsh, `~/.profile` or `~/.bash_profile` for bash): Workbench runs them through your login shell, and adds `~/go/bin` itself.

## Install

1. Install the requirements above, Homebrew first on macOS.
2. Clone and install:

   ```sh
   git clone https://github.com/svadlamudi/workbench
   cd workbench
   make install    # builds, installs ~/.local/bin/workbench, starts the service (systemd user service, or launchd agent on macOS)
   ```

3. Print the login password: `make password`.
4. Open http://127.0.0.1:7878 and sign in. On a remote dev box, keep it on `127.0.0.1` and tunnel to it: `ssh -L 7878:localhost:7878 <host>`.
5. Add a project from the project dropdown: a folder of Go code, a repo or a folder of repos.
6. Optional: put `~/.local/bin` on your login PATH, to run `workbench tour` and the other commands by name.
7. Wire in your tracker, your ticket tool and your skills: [Your setup](setup.md).

| To | Run |
| --- | --- |
| Rebuild and restart | `make restart` |
| Follow the log | `make logs` |
| Remove the binary and the service (the config stays) | `make uninstall` |
| Check the config | `~/.local/bin/workbench -check-config` |
| Keep the Linux service running after you log out | `loginctl enable-linger $USER` |

Without systemd or launchd, `make build` builds `./workbench`: put it on your PATH and run it.

## Renamed from codebrowse

Workbench was called codebrowse. To move an install over:

1. On Linux, stop the old service and move its folders:

   ```sh
   systemctl --user disable --now codebrowse
   mv ~/.config/codebrowse ~/.config/workbench
   mv ~/.cache/codebrowse ~/.cache/workbench    # when it exists
   ```

   On macOS, move the same two folders; [the table in depth](in-depth/install.md#renamed-from-codebrowse) lists the LaunchAgent and the rest of what moves.
2. Run `make install`. On Linux it removes `codebrowse.service` and `~/.local/bin/codebrowse` before it starts `workbench.service`.

Terminals, sign-ins and ask spaces carry over by themselves: [In depth › Renamed from codebrowse](in-depth/install.md#renamed-from-codebrowse) says how.
