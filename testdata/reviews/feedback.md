# Review feedback, round 2 — DEMO-7

Workspace: `/home/me/code/spaces/DEMO-7`; the paths below are relative to it.

Close, but the error paths need work.

### Overall
Keep the API as it is.

## Comments

### web/main.go:3-4

```go
func main() {
	fmt.Println("hi")
```

Use slog here, as the rest of the package does.

### web/web/app.js:10-10

_Still open from round 1._

````js
const x = `a ``` b`;
````

### Why a template?
Plain quotes do.

### api/handler.go:7-8

_On the lines as they were before the change._

```go
if err != nil {
	return nil
```

This check is gone now; was that on purpose?

## Outdated comments

The lines these comments were left on have changed since: check whether they still apply.

### web/old.go:5-5

_Still open from round 1._

```go
var legacy = true
```

Drop this flag.

## Reviewer edits

The reviewer changed these files directly: keep those edits.

- web/main.go
- web/web/app.css
