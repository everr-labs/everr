package sourcemaps

import "testing"

func TestHasContentHash(t *testing.T) {
	for name, want := range map[string]bool{
		"/assets/index-BdN3x8kQ.js":   true, // Vite
		"/static/js/main.3f2a1b9c.js": true, // webpack
		"/out-5XKQ2Z7L.js":            true, // esbuild
		"/app.js":                     false,
		"/assets/vendor-react.js":     false,
		"/assets/chunk-polyfills.mjs": false,
	} {
		if got := hasContentHash(name); got != want {
			t.Errorf("hasContentHash(%q) = %v, want %v", name, got, want)
		}
	}
}
