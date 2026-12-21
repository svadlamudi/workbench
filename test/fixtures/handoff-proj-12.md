# PROJ-12 hand-off: approve as admin

## What ships
Approve as admin on "Before you connect" sends an admin to the organization-wide consent, with the same scopes as the sign-in. All of it sits behind `admin_approval`, off by default.

## Changes per repo
| Repo | Files | What changed |
|---|---|---|
| web | 30 files, 4 new | Approve as admin; Approved and ApprovalFailed phases |
| lib | 8 files | featureflag AdminApproval; proto field 9 external_tenant_id |
| api | 24 files, 3 new | flow approval; StartApproval; completeApproval |

## Acceptance criteria
| ID | Criterion | Verdict | Evidence |
|---|---|---|---|
| R-01 | Requirements note + Approve as admin, flag on only | PASS | runs 4 and 7 (flag off) |
| R-02 | Button goes to /org/consent | PASS | sandbox run 4; real sign-in run 9 |
| R-04 | Non-admin account goes straight to the client list | PARTIAL | run 9: admin account only |
| R-06 | Outside-the-groups hint | PASS (tests) | browser stubs + vitest |

## Passes
Review effort: high (auto).
- Pass 1: 5 findings, round 1
- Pass 9: approve. 5 fixed, re-tested in QA run 10; 3 declined as follow-ups.

## Left for the user
- R-04: the non-admin path was checked with an admin account only. Ship as is, or wait for a non-admin sign-in?
