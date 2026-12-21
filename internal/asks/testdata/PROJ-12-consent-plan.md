# Add "Approve as admin": one grant, then sign-in just works

Approach: A — one organization-wide grant

## Approach

```flow
lanes: [api, web]
nodes:
  - {id: a, lane: api, label: Grant, kind: proposal}
```

## Decisions

### D1 Approval age
- (recommended) Accept any age — simplest
- Max 7 days — stricter
Answer: Accept any age

### D2 Ship behind a flag?
- (recommended) Global flag, off by default — `admin_approval`: ship dark
- No flag — live on merge
- Per-account flag — gradual; needs an admin UI

### D3 Account ID
- [x] Store it — proto field 9
- Derive it — on every call

## Revisions
- Review round 1: Decisions: D1 answered
