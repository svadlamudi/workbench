# DEMO-1 — Export the widget report

Status: draft  
Owner: nobody in particular

## Goal

Export the widget report as CSV so that the **support team** can
filter it in a spreadsheet, with `widget_id` kept as text.

## Steps

1. Add the `export` route.
2. Write the CSV:
   - a header row
   - one row per widget
     - nested deeper
3. Wire the button.

- [ ] Task not done
- [x] Task done

## Loose list

- First item, loose.

- Second item, with a code block:

  ```go
  func export() error {
  	return nil
  }
  ```

## Table

| Step | Owner | Notes |
|---|---|---|
| route | api | `GET /export` |
| csv | web | quoting, **escapes** |

## Code

```sh
make build
make test
```

    indented code line one
    indented code line two

> A quote of the ticket,
> two lines long.
>
> - a list in the quote

Setext title
------------

<details>
<summary>Folded notes</summary>

Inside the fold, a paragraph.

- a list inside the fold

</details>

<div data-line="999">Raw HTML forging a data-line.</div>

```mermaid
graph TD; A-->B
```

---

Last paragraph with a [link](https://example.com) and an ![image](pic.png).
