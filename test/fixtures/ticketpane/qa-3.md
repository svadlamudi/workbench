# nt-export-retries QA 3
Run: 3
Verdict: PASS

## Build and deploy
Environment: sandbox

## Criteria
| ID | Criterion | Verdict | Evidence |
|---|---|---|---|
| R-01 | Same retry guarantees | PASS | backoff log |
| R-02 | commit_manifest retry | PASS | run 41 |
| R-03 | No column ticked | FAIL | form rejected |
| R-04 | 5xx claim | PASS | claim log |
| R-07 | Neutral resume brief | PASS | brief text |
| R-09 | Log lines | PASS | log |
