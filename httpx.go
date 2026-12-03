package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"strconv"
)

// decodeLoose parses JSON into a T. A field of an unexpected type is left empty instead of failing
// the whole value, so a file written by a newer Claude or ticket CLI still reads.
func decodeLoose[T any](data []byte) (T, error) {
	var v T
	err := json.Unmarshal(data, &v)
	var typeErr *json.UnmarshalTypeError
	if errors.As(err, &typeErr) {
		err = nil
	}
	return v, err
}

func httpErr(w http.ResponseWriter, code int, err error) {
	if code >= 500 {
		slog.Warn("request failed", "code", code, "error", err)
	}
	http.Error(w, err.Error(), code)
}

// requestValues returns a request's parameters: the string, number and boolean fields of a JSON
// object body over the query string, or else the query string and form fields, as app.js's
// api() sends them.
func requestValues(r *http.Request) (url.Values, error) {
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		if err := r.ParseForm(); err != nil {
			return nil, err
		}
		return r.Form, nil
	}
	var body map[string]any
	dec := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
	dec.UseNumber()
	if err := dec.Decode(&body); err != nil {
		return nil, fmt.Errorf("bad JSON body: %w", err)
	}
	v := r.URL.Query()
	for k, x := range body {
		switch x := x.(type) {
		case string:
			v.Set(k, x)
		case json.Number:
			v.Set(k, x.String())
		case bool:
			v.Set(k, strconv.FormatBool(x))
		}
	}
	return v, nil
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(v)
}

// writeJSONAs writes v as JSON with the status code.
func writeJSONAs(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeJSONCode(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

// askspaceDecode reads a request's JSON body, at most maxAskspaceBody bytes, into v.
func askspaceDecode(r *http.Request, v any) error {
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		return errors.New("send the request as JSON")
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, maxAskspaceBody)).Decode(v); err != nil {
		return fmt.Errorf("bad JSON body: %w", err)
	}
	return nil
}

// attachSniff is the type of an image kept, sniffed from its first bytes as browsers sniff them:
// one of attachTypes, else ok is false.
func attachSniff(data []byte) (string, bool) {
	typ := http.DetectContentType(data)
	_, ok := attachTypes[typ]
	return typ, ok
}

const attachHashLen = 32 // hex digits of the sha256 naming a kept image

// attachTypes are the types of the images kept, as http.DetectContentType sniffs them, with the
// extension each is kept with.
var attachTypes = map[string]string{"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp"}

var errAttachType = errors.New("only PNG, JPEG, GIF and WebP images can be attached; SVG, HEIC and other types cannot")

const maxAskspaceBody = 16 << 10
