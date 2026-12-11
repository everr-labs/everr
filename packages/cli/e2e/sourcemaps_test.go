package e2e

import (
	"bytes"
	"compress/gzip"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const mapJSON = `{"version":3,"sources":["../../src/main.ts"],"names":[],"mappings":"AAAA"}`

// buildRepo writes a git repository with a build under web/dist and returns
// its root and HEAD.
func buildRepo(t *testing.T, env *Env, files map[string]string) (string, string) {
	t.Helper()
	root := filepath.Join(env.HomeDir, "repo")
	for name, contents := range files {
		path := filepath.Join(root, "web", "dist", name)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(contents), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	git := func(args ...string) string {
		cmd := exec.Command("git", append([]string{"-c", "user.name=t", "-c", "user.email=t@example.test"}, args...)...)
		cmd.Dir = root
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	git("init", "-q")
	git("remote", "add", "origin", "git@github.com:Acme/Web.git")
	git("add", ".")
	git("commit", "-qm", "build")
	return root, git("rev-parse", "HEAD")
}

func gunzip(t *testing.T, body string) string {
	t.Helper()
	zr, err := gzip.NewReader(bytes.NewReader([]byte(body)))
	if err != nil {
		t.Fatal(err)
	}
	out, err := io.ReadAll(zr)
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}

func TestSourcemapsUploadSendsEachMapWithItsBuild(t *testing.T) {
	srv := newCloudServer(t, map[string]reply{"POST /api/source-maps": {Body: `{"mapId":"abc","segments":1}`}})
	env := NewEnv(t).Setenv("EVERR_API_KEY", "ek_ci").Setenv("EVERR_API_URL", srv.URL)
	root, head := buildRepo(t, env, map[string]string{
		"assets/index-BdN3x8kQ.js":      "x()",
		"assets/index-BdN3x8kQ.js.map":  mapJSON,
		"assets/index-BdN3x8kQ.css":     "a{}",
		"assets/index-BdN3x8kQ.css.map": mapJSON,
	})
	cmd := env.Command("sourcemaps", "upload", "web/dist", "--service", "web", "--version", "1.2.3")
	cmd.Dir = root

	res := RunCmd(t, cmd).Success(t)
	want := "uploaded assets/index-BdN3x8kQ.js.map -> /assets/index-BdN3x8kQ.js (1 segments)\n" +
		"Uploaded 1 source maps for web@1.2.3.\n"
	if res.Stdout != want {
		t.Errorf("stdout:\n%s\nwant:\n%s", res.Stdout, want)
	}
	srv.expect(t, "POST /api/source-maps", 1, "ek_ci")
	got := srv.requests("POST /api/source-maps")[0]
	if body := gunzip(t, got.Body); body != mapJSON {
		t.Errorf("body = %s", body)
	}
	for key, value := range map[string]string{
		"service": "web", "version": "1.2.3", "bundlePath": "/assets/index-BdN3x8kQ.js",
		"mapDir": "web/dist/assets", "repository": "https://github.com/acme/web", "revision": head,
	} {
		if got.Query.Get(key) != value {
			t.Errorf("%s = %q, want %q", key, got.Query.Get(key), value)
		}
	}
}

func TestSourcemapsUploadReportsEachFailureAndExitsNonzero(t *testing.T) {
	srv := newCloudServer(t, map[string]reply{
		"POST /api/source-maps": {Status: 400, Body: `{"error":"The source map is not valid JSON."}`},
	})
	env := NewEnv(t)
	env.WriteSession(srv.URL, "token")
	root, _ := buildRepo(t, env, map[string]string{
		"app.js":      "x()",
		"app.js.map":  "{",
		"lost.js.map": mapJSON,
	})
	cmd := env.Command("sourcemaps", "upload", "web/dist", "--service", "web", "--url-prefix", "/static")
	cmd.Dir = root

	res := RunCmd(t, cmd).Failure(t, 1)
	for _, line := range []string{
		"failed   app.js.map: The source map is not valid JSON.\n",
		"failed   lost.js.map: no bundle lost.js beside the map\n",
	} {
		assertContains(t, res.Stdout, line)
	}
	assertContains(t, res.Stderr,
		"warning: no content hash in the name of /static/app.js (2 of 2 bundles); pass --version",
		"2 of 2 source maps for web failed to upload")
	srv.expect(t, "POST /api/source-maps", 1, "token")
}

func TestSourcemapsUploadNeedsAService(t *testing.T) {
	res := NewEnv(t).Run("sourcemaps", "upload", ".").Failure(t, 2)
	assertContains(t, res.Stderr, "--service <NAME>")
}
