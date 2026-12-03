package testkit

// LSPDoc returns the version and text of a didOpen or didChange, and its document's URI.
func LSPDoc(params map[string]any) (int, string, string) {
	td, _ := params["textDocument"].(map[string]any)
	version, _ := td["version"].(float64)
	uri, _ := td["uri"].(string)
	if text, ok := td["text"].(string); ok {
		return int(version), text, uri
	}
	changes, _ := params["contentChanges"].([]any)
	if len(changes) != 1 {
		return int(version), "", uri
	}
	text, _ := changes[0].(map[string]any)["text"].(string)
	return int(version), text, uri
}
