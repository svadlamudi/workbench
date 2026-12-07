# Walkthroughs: in depth

Every detail of what the [Walkthroughs guide](../walkthroughs.md) shows step by step.

A walkthrough is a list of steps, each a file plus line ranges plus a Markdown note. It opens in the Walkthrough tab of the right panel. Next/Prev (or F8 / Shift+F8) jump to each step and highlight its lines, and the steps are numbered in the gutter. It doesn't take over the editor: you can still browse, Ctrl+Click and Ctrl+G between steps, then press Next to continue. While one is open, the Walkthrough button of the right strip turns the colour of the step marks, and its tooltip names the walkthrough and your step, even with the panel closed. The current step is part of the URL, so reloading or sharing the link keeps your place: a shared link opens the Walkthrough tab, while a reload leaves the right panel as you left it, closed or on another tab. Every step is a history entry, so Back works too.

A walkthrough is written as JSON:

```json
{
  "title": "How a request is handled",
  "project": "my-service",
  "steps": [
    {
      "title": "Routing",
      "file": "cmd/server/main.go",
      "lines": "40-72",
      "note": "`main` wires the router.\n\n- At [line 58](L58) the `/orders` routes are registered.\n- Middleware is set up in [newRouter](internal/http/router.go:12)."
    },
    {
      "title": "The handler",
      "file": "internal/http/orders.go",
      "lines": "88-131,140-152"
    }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `title` | Shown in the panel header and in the tooltip of the right strip's Walkthrough button. |
| `project` | Project id, name or path. Optional when the step files are absolute paths. |
| `steps[].title` | Short step name for the step list. |
| `steps[].file` | Path relative to the project root, or absolute. |
| `steps[].lines` | Ranges to highlight, same syntax as `l` in deep links. The first range is where the step lands. |
| `steps[].note` | Markdown: paragraphs, `-` and `1.` lists, `` `code` ``, `**bold**`, links. A link to `L42` or `L42-L50` jumps within the step's file; `path/file.go:42` jumps elsewhere. |

To turn the JSON into a link, pipe it into `workbench tour`. The command checks that every file exists and every line range is inside the file, and prints the URL:

```sh
workbench tour < tour.json
# http://devbox:7878/#tour=<compressed tour>
```

Every tour created this way is also saved, to `~/.config/workbench/tours/` or, for a ticket's workspace, to its docs folder's `walkthroughs/tours/`, and appears in the **Walkthroughs** list. To open the list, click the Walkthrough button of the right strip. Pass `-no-save` to only print the link.

The Walkthrough tab can also write one for you. Opened on a workspace that has none, it runs Claude Code headless (`claude -p`, restricted, with read-only tools, no git in a PR space, the reads of Jira and GitHub and the plugins of `agent_plugins` as the Agent tab has them), or Codex (`codex exec --json` in its read-only sandbox, every MCP server of its config turned off, as the Agent tab runs it), over the workspace's changes against its base, shows what the agent reads as it goes, checks the result like `workbench tour` does (steps still wrong after the agent's fix are dropped, and the tab lists them) and opens it at step 1. Beside Generate, Regenerate and Try Again a row picks what writes it: the agent (Claude or Codex), the model (Claude: Default, Opus 5.5, Fable 5.1, Sonnet 5.5, Haiku 5.5 or a custom model id; Codex: Default, the model of `~/.codex/config.toml`, shown as Default (gpt-6-astra), or a custom model id) and the effort (as the Agent tab offers them); your picks are kept in the browser, each agent's apart, and the tab shows what wrote the walkthrough shown (Generated · Opus 5.5 · high). A generation may take `walkthrough_timeout` (20 minutes by default); one that runs out of time offers **Finish Now** besides Try Again, which resumes the same conversation (`claude --resume`, `codex exec resume`) and asks for the walkthrough at once from what the agent has read, within 4 minutes, checked and fixed as usual. The walkthrough is saved to the Walkthroughs list too, and marked out of date, with Regenerate, once the changes move on (committing them doesn't count). Below the steps you can ask the agent about the step shown, in the conversation that wrote the walkthrough; code references in the answer open the file. This runs programs, so like the terminals it exists only with a loopback `listen` or `allow_remote_terminals`.

Workbench keeps a workspace's walkthroughs, the record of the one of its changes and of each of code (the walkthrough, the change set it is of and the conversation its questions go on in) and its entries of the Walkthroughs list, in `~/.config/workbench/walkthroughs/` and `tours/`. A ticket's workspace keeps its own beside its docs, in `<docs folder>/walkthroughs/` (`changes.json`, `code/<conversation>-<answer>.json` and `tours/`), so that the ticket tool's `clean` removes them with it and the list, which reads every ticket workspace's, loses them with the workspace. As Workbench finds a ticket workspace (each one when it starts), or the first time it reads or writes the workspace's walkthroughs, it moves what the config folder still holds of them there, once, and logs it; of a record or an entry both hold it keeps the newer and sets the other aside in `<docs folder>/walkthroughs/.backups/`, deleting neither. A walkthrough that finishes after its workspace was removed is kept nowhere. The questions and answers below the steps are kept in the browser, each walkthrough's chat apart.

A ticket's walkthrough is ready by the time you review it. A ticket workflow runs `workbench walkthrough <KEY> --wait` before it moves the ticket to Awaiting review, as the built-in ticket prompt does: the running Workbench writes the walkthrough of the changes of the ticket's workspace as the Walkthrough tab's Generate does, with Claude's own model and effort (the tab's pickers are the browser's), and the tab shows the run as its own; the command waits for it, `--timeout` long (10 minutes by default), leaving a run still going then to go on in Workbench. It reads the config Workbench runs on (`WORKBENCH_CONFIG`, else `~/.config/workbench/config.json`) without writing it, signs in at its `listen` address with its password, which it never prints, and takes a ticket's key or a path in its workspace; it writes nothing while the walkthrough of the present changes is current, nor while one is being written, which with `--wait` it waits for and then asks again, as the changes may have moved on since that run began (a run of the changes another began that fails ends it as a failure of its own), and it never starts Workbench, writes the walkthroughs itself or runs `walkthrough_cmd`. It exits 0 once the walkthrough is ready or current (without `--wait`, once it is being written), 1 when the run failed, 2 when it is refused (no ticket workspace, no changes, no Workbench answering, a password Workbench refuses) and 3 when `--wait` timed out.

```sh
workbench walkthrough PROJ-123 --wait
# walkthrough of PROJ-123: writing it; waiting for it…
# walkthrough of PROJ-123: ready, 7 steps
```

For a ticket workflow that does not run the command, Workbench writes the walkthrough itself once it sees the ticket come to await review with changes and no current walkthrough or run (`auto_walkthrough`, on by default): one at a time, the others waiting their turn, once per ticket and change set, a run its stop cut off written again after the restart. On the Board, an Awaiting review card shows the walkthrough's mark beside Review: green once the walkthrough of its changes is ready, pulsing while it is written, its tooltip saying which; a click opens the workspace's Walkthrough tab.

The JSON is compressed (raw deflate + base64url), so a tour with 7 steps and short notes fits in about 2 KB. The links work in any browser that can reach the server. Set `public_url` in the config so the printed links use the right host name. You can also put the JSON in the link uncompressed: `#tour=<URL-encoded JSON>`.
