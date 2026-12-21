# Add "Approve as admin": one grant, then sign-in just works

The approach: one organization-wide grant by an admin, then every sign-in takes the same scopes.

Approach: A — one organization-wide grant

## Approach

```flow
lanes:
  - {id: customer, label: Customer}
  - {id: idp, label: Identity provider}
  - {id: acme, label: acme · api + web}
nodes:
  - {id: user, lane: customer, label: Non-admin user, sub: Sign in, kind: current, row: 0}
  - {id: need, lane: idp, label: Need admin approval, sub: delegated scopes, kind: current, row: 0}
  - {id: stuck, lane: acme, label: Setup stuck, sub: "today: support ticket", kind: current, row: 0}
  - {id: admin, lane: customer, label: Global admin, sub: Approve as admin, kind: proposal, row: 1}
  - {id: consent, lane: idp, label: org consent (v2), sub: same scopes, kind: proposal, row: 1}
  - {id: approved, lane: acme, label: Approved screen, sub: flag admin_approval, kind: proposal, row: 1}
  - {id: any, lane: customer, label: Any account, sub: Sign in again, kind: verified, row: 2}
  - {id: list, lane: acme, label: Client list, sub: "admin ✓ · non-admin ?", kind: unresolved, row: 2}
edges:
  - {from: user, to: need}
  - {from: need, to: stuck}
  - {from: admin, to: consent}
  - {from: consent, to: approved}
  - {from: any, to: list, kind: verified}
views:
  - {id: today, label: Today, nodes: [user, need, stuck]}
  - {id: approve, label: With Approve as admin, nodes: [admin, consent, approved, any, list], default: true}
  - {id: fail, label: Failure paths, nodes: [user, need, stuck, list]}
```

## Decisions

### D1 Approval age
- (recommended) Accept any age — simplest
- Max 7 days — stricter

### D2 Ship behind a flag?
- (recommended) Global flag, off by default — `admin_approval`: ship dark, turn on per rollout.
- No flag — live on merge. Simplest, but no way back without a revert.
- Per-account flag — gradual by customer. Needs an admin UI.

### D3 Single-client hint
- (recommended) Same hint there too — one message
- No hint — quieter

## Steps
1. Build it.
