# Walkthroughs

A walkthrough is a tour of code: a list of steps, each a file, its lines and a note. It opens in the Walkthrough tab, beside the code it is about. [In depth](in-depth/walkthroughs.md) has every detail.

[![A walkthrough of how Export CSV reaches the invoices, its first step highlighted](../walkthrough.png)](../walkthrough.png)

## Take a walkthrough

1. Open the Walkthrough tab from the right strip, or the palette's **Walkthrough**.
2. Press **Next** and **Prev** (or **F8** and **Shift+F8**): each step opens its file and highlights its lines.
3. Click a link in a note to jump to the line it names.
4. **All Walkthroughs** lists the saved ones.

## Have one written

1. Open the Walkthrough tab on a workspace that has none.
2. Pick the agent, Claude or Codex, the model and the effort, and press **Generate Walkthrough**. It reads the workspace's changes, read-only, and writes the tour.

A ticket's walkthrough is ready before you review it: the ticket workflow runs `workbench walkthrough <KEY> --wait` before it hands off, and Workbench writes one itself for a ticket that hands off without (`auto_walkthrough`). An answer of [Ask a Question](agent.md#ask-a-question) becomes one in one click.

## Write one yourself

1. Write the steps as JSON:

   ```json
   {
     "title": "How a request is handled",
     "project": "my-service",
     "steps": [
       { "title": "Routing", "file": "cmd/server/main.go", "lines": "40-72",
         "note": "`main` wires the router. At [line 58](L58) the `/orders` routes are registered." },
       { "title": "The handler", "file": "internal/http/orders.go", "lines": "88-131,140-152" }
     ]
   }
   ```

2. Turn it into a link: `workbench tour < tour.json`. It checks every file and line range, saves the tour and prints its URL.
3. Open the link, or share it: it works in any browser that reaches Workbench.

| Field | Meaning |
| --- | --- |
| `title` | the walkthrough's title |
| `project` | project id, name or path; optional when the files are absolute |
| `steps[].file` | path relative to the project root, or absolute |
| `steps[].lines` | ranges to highlight, as in a [deep link](code.md#deep-links); the first is where the step lands |
| `steps[].note` | Markdown; a link to `L42` or `L42-L50` jumps within the step's file, `path/file.go:42` elsewhere |
