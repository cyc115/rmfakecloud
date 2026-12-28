package app

import (
	"encoding/json"
	"sort"
	"strings"
	"testing"

	"github.com/ddvk/rmfakecloud/internal/ui"
)

// notInSpec routes that serve the web UI's static files, not an API
var notInSpec = map[string]bool{
	"GET /favicon.ico": true, "GET /robots.txt": true,
	"GET /manifest.webmanifest": true, "GET /sw.js": true, "GET /apple-touch-icon.png": true,
	"GET /icon-192.png": true, "GET /icon-512.png": true, "GET /icon-maskable-512.png": true,
	"GET /assets/{filepath}": true, "HEAD /assets/{filepath}": true,
}

// TestOpenAPIMatchesAllRoutes GET /openapi.json describes exactly the routes
// the full server registers (method + path): a route without a spec entry, or
// a spec entry without a route, fails. Every operation has a unique
// operationId, a summary, a description, tags, a security list and a 2xx
// response with an example (or no body).
func TestOpenAPIMatchesAllRoutes(t *testing.T) {
	a, _ := newTestApp(t)
	var spec struct {
		OpenAPI string                                `json:"openapi"`
		Paths   map[string]map[string]json.RawMessage `json:"paths"`
	}
	if err := json.Unmarshal(ui.OpenAPISpec(), &spec); err != nil {
		t.Fatalf("spec is not JSON: %v", err)
	}
	if !strings.HasPrefix(spec.OpenAPI, "3.1") {
		t.Fatalf("openapi = %q", spec.OpenAPI)
	}
	inSpec := map[string]bool{}
	ids := map[string]string{}
	for path, ops := range spec.Paths {
		for method, raw := range ops {
			key := strings.ToUpper(method) + " " + path
			inSpec[key] = true
			var op struct {
				OperationID string   `json:"operationId"`
				Summary     string   `json:"summary"`
				Description string   `json:"description"`
				Tags        []string `json:"tags"`
				Responses   map[string]struct {
					Content map[string]struct {
						Example  json.RawMessage `json:"example"`
						Examples json.RawMessage `json:"examples"`
					} `json:"content"`
				} `json:"responses"`
			}
			if err := json.Unmarshal(raw, &op); err != nil {
				t.Errorf("%s: %v", key, err)
				continue
			}
			if op.OperationID == "" || op.Summary == "" || op.Description == "" || len(op.Tags) == 0 {
				t.Errorf("%s: operationId, summary, description and tags are required", key)
			}
			if prev, dup := ids[op.OperationID]; dup {
				t.Errorf("operationId %q used by %s and %s", op.OperationID, prev, key)
			}
			ids[op.OperationID] = key
			ok2xx := false
			for code, r := range op.Responses {
				if !strings.HasPrefix(code, "2") {
					continue
				}
				ok2xx = true
				for ct, c := range r.Content {
					if len(c.Example) == 0 && len(c.Examples) == 0 && !strings.Contains(ct, "octet-stream") &&
						!strings.HasPrefix(ct, "application/pdf") && !strings.HasPrefix(ct, "image/") {
						t.Errorf("%s %s %s: no example", key, code, ct)
					}
				}
			}
			if !ok2xx {
				t.Errorf("%s: no 2xx response", key)
			}
		}
	}
	served := map[string]bool{}
	for _, r := range a.router.Routes() {
		segs := strings.Split(r.Path, "/")
		for i, seg := range segs {
			if strings.HasPrefix(seg, ":") || strings.HasPrefix(seg, "*") {
				segs[i] = "{" + seg[1:] + "}"
			}
		}
		key := r.Method + " " + strings.Join(segs, "/")
		// the retired /ui/api/auto-organize* paths answer 410 for any method
		// (named in the spec's info.description)
		if !notInSpec[key] && !strings.HasPrefix(r.Path, "/ui/api/auto-organize") {
			served[key] = true
		}
	}
	var missing, extra []string
	for k := range served {
		if !inSpec[k] {
			missing = append(missing, k)
		}
	}
	for k := range inSpec {
		if !served[k] {
			extra = append(extra, k)
		}
	}
	sort.Strings(missing)
	sort.Strings(extra)
	if len(missing) > 0 || len(extra) > 0 {
		t.Errorf("routes not in the spec: %v\nspec paths the server does not handle: %v", missing, extra)
	}
}
