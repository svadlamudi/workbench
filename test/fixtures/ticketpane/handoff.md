# nt-export-retries hand-off: one retry policy

## What ships
One retry policy for every exporter, safe claims on failed uploads, and a clear quota refusal.

## Changes per repo
| Repo | Files | What changed |
|---|---|---|
| api | 7 files | One `retry.Policy` for every exporter; claim handed back on 5xx; quota deny reply. |
| web | 2 files | Export form submits with no column ticked. |

## Acceptance criteria
| ID | Criterion | Verdict | Evidence |
|---|---|---|---|
| R-01 | Every exporter gets the same retry guarantees | PASS | `api/retry/backoff_test.go:88`; qa-3 |
| R-02 | A failed commit_manifest leaves the run able to retry | PASS | qa-3 |
| R-03 | The export form submits with no column ticked | PASS | qa-2 |
| R-04 | A 5xx upload gives back its one-time claim | PASS | qa-3 |
| R-05 | Queued runs are handled at every stop | PASS (tests) | unit tests |
| R-06 | The client never retries a write that may have landed | PARTIAL | 429 only |
| R-07 | A resumed non-export run gets a neutral resume brief | PASS | qa-3 |
| R-08 | A quota refusal says so, not the generic deny | UNVERIFIED | being fixed |
| R-09 | Every retry log line carries run id and attempt | PASS | qa-3 |
| R-10 | The README retry table matches the code | | |

## Passes
- Pass 1: 3 findings, round 1
- Pass 2: approve. 3 fixed, re-tested in QA run 3.

## Left for the user
- R-06: should a `503` with `Retry-After` be retried too? The store documents it as safe; the criterion names only 429.
