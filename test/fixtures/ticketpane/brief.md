# Export retries: fixes from the full-repo review

Key: nt-export-retries (no Jira ticket)

## Acceptance criteria

- R-01: Every exporter that writes to object storage gets the same retry guarantees. The backoff cap
  (`retry.MaxDelay`), full jitter and the 5-attempt limit apply to `export_csv`, `export_parquet`,
  `export_manifest` (its summary and the uploaded sheet) and the chunk writes inside `export_bundle`.
- R-02: A failed `commit_manifest` leaves the run able to retry. `state.Committed[run]` is set only
  after the commit succeeds, so a retry isn't refused.
- R-03: The export form can be submitted with no column ticked (meaning every column). The
  at-least-one rule still holds for scope "Custom".
- R-04: An upload whose `PUT` returns a 5xx gives back its one-time claim, so a corrected retry runs.
- R-05: Queued runs are handled at every stop. On a deploy hand-off no queued run starts.
- R-06: The client never retries a write whose request may have reached the store, and it does retry
  a 429 after `Retry-After`.
- R-07: A resumed run that isn't an export gets a neutral resume brief, not the export's.
- R-08: A user refused only for the quota rule gets a reply saying so, not the generic deny message.
- R-09: Every retry log line carries the run id and the attempt number.
- R-10: The README's retry table matches the code.

## Guidance

- Keep the retry policy in one place.
- Out of scope: the import path.
