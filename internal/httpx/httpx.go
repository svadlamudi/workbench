package httpx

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

// DecodeLoose parses JSON into a T. A field of an unexpected type is left empty instead of failing
// the whole value, so a file written by a newer Claude or ticket CLI still reads.
func DecodeLoose[T any](data []byte) (T, error) {
	var v T
	err := json.Unmarshal(data, &v)
	var typeErr *json.UnmarshalTypeError
	if errors.As(err, &typeErr) {
		err = nil
	}
	return v, err
}

func HTTPErr(w http.ResponseWriter, code int, err error) {
	if code >= 500 {
		slog.Warn("request failed", "code", code, "error", err)
	}
	http.Error(w, err.Error(), code)
}

// RequestValues returns a request's parameters: the string, number and boolean fields of a JSON
// object body over the query string, or else the query string and form fields, as app.js's
// api() sends them.
func RequestValues(r *http.Request) (url.Values, error) {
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

func WriteJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(v)
}

// WriteJSONAs writes v as JSON with the status code.
func WriteJSONAs(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func WriteJSONCode(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

// AskspaceDecode reads a request's JSON body, at most MaxAskspaceBody bytes, into v.
func AskspaceDecode(r *http.Request, v any) error {
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		return errors.New("send the request as JSON")
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, MaxAskspaceBody)).Decode(v); err != nil {
		return fmt.Errorf("bad JSON body: %w", err)
	}
	return nil
}

// AttachSniff is the type of an image kept, sniffed from its first bytes as browsers sniff them:
// one of AttachTypes, else ok is false.
func AttachSniff(data []byte) (string, bool) {
	typ := http.DetectContentType(data)
	_, ok := AttachTypes[typ]
	return typ, ok
}

const AttachHashLen = 32 // hex digits of the sha256 naming a kept image

// AttachTypes are the types of the images kept, as http.DetectContentType sniffs them, with the
// extension each is kept with.
var AttachTypes = map[string]string{"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp"}

var ErrAttachType = errors.New("only PNG, JPEG, GIF and WebP images can be attached; SVG, HEIC and other types cannot")

const MaxAskspaceBody = 16 << 10
