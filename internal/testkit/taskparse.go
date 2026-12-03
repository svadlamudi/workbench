//go:build darwin || linux

package testkit

// TidyText is a task as typed, with a ticket, a link, a pull request of the inbox and a quoted note.
const TidyText = `Get rfc doc for saml by next wednesday proj-1003 https://docs.example.com/rfc, see https://github.com/acme/api/pull/175. "ask legal first"`
