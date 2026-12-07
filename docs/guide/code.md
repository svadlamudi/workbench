# Reading and editing code

Go to definition, usages and implementations come from gopls, so they are type-accurate across the modules of a `go.work`, the standard library and the module cache. The editors are Monaco, VS Code's editor. [In depth](in-depth/code.md) has every detail.

[![An editor with a Go file, the project tree and the changes against main](../screenshot.png)](../screenshot.png)

## Find your way

1. Open a project from the project dropdown, or a workspace from the Workspaces pane.
2. Press **Cmd+K** (Ctrl+K off the Mac) anywhere, terminals included, and type: a file, a symbol, a ticket, a workspace, a command or a question. **Enter** runs the top row; **Tab** lists its other actions.
3. **Ctrl+Click** (Cmd+Click on a Mac) a name to go to its declaration; on a declaration it lists the usages.
4. **Alt+←** goes back, **Alt+→** forward. Every jump is a browser history entry.
5. **Cmd+Shift+F** searches the workspace's repos with `git grep`, listing the matches as you type.

[![The palette searching for export: the workspace, two tickets and six files](../palette.png)](../palette.png)

## Edit and save

1. Type in any file of the project. A dot on its tab marks unsaved edits.
2. Press **Cmd+S**. A Go file is formatted and its imports organized first.
3. If the file changed on disk meanwhile, pick **Compare**, **Load Disk Version** or **Keep Mine** in the banner.

Unsaved edits survive a crash, a reload and a restart: Workbench keeps them as a draft on the server, and the file opens with them again. Files can be edited where terminals are allowed (a loopback `listen`, or `allow_remote_terminals`); elsewhere they are read-only.

## Hand code to Claude

1. Select some lines.
2. Press **Cmd+Alt+K** (Send to Claude Code): `path:lines` and the lines go into the prompt of the workspace's Claude Code session, without pressing Enter.
3. Type your question after them and press Enter.

**Ctrl+Alt+A** (Ask About Selection) asks the walkthrough's chat about the lines instead.

## Keyboard

| Key | Does |
| --- | --- |
| Cmd+K | the palette: `>` commands, `/` files, `@` symbols, `:42` a line, `~` workspaces, `#` tickets |
| Double Shift | search everywhere |
| Ctrl+P, Ctrl+E | go to a file, the recent files |
| Cmd+Shift+N, Cmd+F12 | go to a symbol, the file's structure |
| Ctrl+Click, Ctrl+B or F12 | go to the declaration |
| Ctrl+G | the usages of the symbol at the caret |
| Ctrl+Alt+B, Ctrl+Shift+B | the implementations, the type declaration |
| Alt+Space | peek at the definition |
| Alt+← / Alt+→ | back, forward |
| Cmd+Shift+F | find in files |
| Ctrl+\\, Ctrl+Shift+\\ | split the editor right, down |
| Alt+W, Alt+Shift+T | close a tab, reopen it |
| Alt+Tab | switch workspaces, as ⌘Tab switches apps |
| Alt+0, Alt+1 | the Changes view, the project tree |
| Alt+2 to Alt+7 | the Ticket, Plan, Artifacts, Stacks, Rounds and Env tabs |
| Alt+F12 | the terminal |
| Cmd+Alt+K | send the selection to Claude Code |
| Alt+Shift+C | copy a link to the lines |

Inside an editor, letters type and Monaco's own keys work; the review keys move to **Alt+X**, **Alt+U** and **Alt+D**. On the Dashboard, **T**, **B** and **Q** switch Today, the Board and the Queue, and **A** opens Ask a Question. [In depth › Keyboard](in-depth/code.md#keyboard) lists every key.

## Deep links

The address bar always links to where you are. Click a line number to highlight it, Shift+click to extend the range and Ctrl+click to add another; **Copy Link** in the status bar, or **Alt+Shift+C**, copies a link to the highlighted lines.

```
http://host:7878/#p=<project>&f=<file>&l=<lines>
```

| Param | Meaning |
| --- | --- |
| `p` | Project id: the slugified folder name, for example `my-repo`. Optional if `f` is absolute. |
| `f` | File path, absolute or relative to the project root, URL-encoded. |
| `l` | Lines to highlight: `42`, `10-20` or `10-20,31,40-45` (`L10-L20` also works). The view jumps to the first range. |
| `c` | A line to place the caret on without highlighting it. |
