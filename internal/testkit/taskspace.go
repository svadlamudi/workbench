//go:build darwin || linux

package testkit

import (
	"net/http/httptest"
	"testing"
)

func ErrorOf(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	return Decode[map[string]any](t, rec)["error"].(string)
}
