package testkit

var DashNow = LedgerNow

// Session ids of the synthetic Claude dir.
const SidA = "11111111-1111-4111-8111-111111111111" // live, busy after its turn ended: workflows still run
const SidB = "22222222-2222-4222-8222-222222222222" // live, waiting, in DEMO-1's tmux pane
const SidC = "33333333-3333-4333-8333-333333333333" // live, idle with a background shell
const SidD = "44444444-4444-4444-8444-444444444444" // live, idle after an interrupt, started from a shell pane
const SidE = "55555555-5555-4555-8555-555555555555" // exited in DEMO-3's pane
const SidF = "66666666-6666-4666-8666-666666666666" // launching in NEW-9's pane
const SidG = "77777777-7777-4777-8777-777777777777" // DEMO-1's earlier session, later resumed as sidH
const SidK = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" // registered to DEMO-2 in sessions/ only
