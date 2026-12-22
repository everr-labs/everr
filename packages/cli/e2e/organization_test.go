package e2e

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

const twoOrganizations = `{"name":"Alice","email":"alice@example.test","userId":"alice",` +
	`"organizations":[{"id":"org-personal","name":"Projects"},{"id":"org-client","name":"Projects"}]}`

const oneOrganization = `{"name":"Alice","email":"alice@example.test","userId":"alice",` +
	`"organizations":[{"id":"org-personal","name":"Projects"}]}`

const noOrganizations = `{"name":"Alice","email":"alice@example.test","userId":"alice","organizations":[]}`

func organizationServer(t *testing.T, account string) *cloudServer {
	t.Helper()
	srv := newLoginServer(t, account, http.StatusOK)
	for _, org := range []string{"org-personal", "org-client"} {
		srv.route("GET /api/cli/orgs/"+org+"/me", reply{Body: `{"name":"Alice","email":"alice@example.test","userId":"alice",` +
			`"organizationId":"` + org + `","organizationName":"Projects","ingestEndpoint":"https://ingest.example.test"}`})
		srv.route("POST /api/cli/orgs/"+org+"/sql", reply{Body: `{"data":"` + org + `"}` + "\n"})
	}
	return srv
}

func organizationGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

func inDirectory(t *testing.T, env *Env, dir string, args ...string) Result {
	t.Helper()
	cmd := env.Command(args...)
	cmd.Dir = dir
	return RunCmd(t, cmd)
}

func TestCloudOrganizationsResolveFlagLinkAndDefault(t *testing.T) {
	srv := organizationServer(t, twoOrganizations)
	env := NewEnv(t)
	login := env.Run("cloud", "login", "--url", srv.URL, "--no-open").Success(t)
	assertContains(t, login.Stdout, "Logged in as alice@example.test", "cloud org use --org <id>")
	assertContains(t, env.Run("cloud", "query", "SELECT 1").Failure(t, 1).Stderr, srv.URL, "no organization selected")
	env.Run("cloud", "org", "use", "--org", "org-personal").Success(t)

	repo := env.InitGitRepo("repo", "project", "git@github.com:customer/project.git")
	nested := filepath.Join(repo, "nested", "src")
	if err := os.MkdirAll(nested, 0o755); err != nil {
		t.Fatal(err)
	}
	worktree := filepath.Join(env.HomeDir, "worktree")
	organizationGit(t, repo, "worktree", "add", "--detach", worktree)
	clone := filepath.Join(env.HomeDir, "clone")
	organizationGit(t, env.HomeDir, "clone", repo, clone)
	configPath := filepath.Join(organizationGit(t, repo, "rev-parse", "--path-format=absolute", "--git-common-dir"), "config")
	assertContains(t, env.Run("cloud", "link").Failure(t, 1).Stderr, "requires a Git worktree")
	assertContains(t, inDirectory(t, env, nested, "cloud", "link", "--check").Failure(t, 1).Stderr, "no project link", configPath)
	assertContains(t, inDirectory(t, env, nested, "cloud", "link").Failure(t, 1).Stderr, "--org <id>")
	link := inDirectory(t, env, nested, "cloud", "link", "--org", "org-client").Success(t)
	assertContains(t, link.Stdout, "Projects (org-client)", configPath)
	assertContains(t, inDirectory(t, env, worktree, "cloud", "link", "--check").Success(t).Stdout, "org-client", configPath)
	assertContains(t, inDirectory(t, env, worktree, "cloud", "link").Success(t).Stdout, "org-client", configPath)

	for _, tc := range []struct{ dir, id, source, config string }{
		{nested, "org-client", "git-local", configPath}, {worktree, "org-client", "git-local", configPath},
		{clone, "org-personal", "default", ""}, {env.HomeDir, "org-personal", "default", ""},
	} {
		status := inDirectory(t, env, tc.dir, "cloud", "status", "--json").Success(t).JSON(t).(map[string]any)
		if status["organizationId"] != tc.id || status["organizationName"] != "Projects" || status["orgSource"] != tc.source ||
			status["url"] != srv.URL || status["ingestEndpoint"] != "https://ingest.example.test" ||
			(tc.config != "" && status["configPath"] != tc.config) || (tc.config == "" && status["configPath"] != nil) {
			t.Errorf("unexpected status in %s: %v", tc.dir, status)
		}
	}
	flag := inDirectory(t, env, nested, "cloud", "status", "--org", "org-personal", "--json").Success(t).JSON(t).(map[string]any)
	if flag["orgSource"] != "flag" || flag["configPath"] != nil || flag["organizationId"] != "org-personal" {
		t.Fatalf("explicit status = %v", flag)
	}
	assertContains(t, inDirectory(t, env, nested, "cloud", "query", "SELECT 1", "--org", "org-personal").Success(t).Stdout, `"org-personal"`)
	assertContains(t, inDirectory(t, env, nested, "cloud", "query", "SELECT 1").Success(t).Stdout, `"org-client"`)
	changed := inDirectory(t, env, nested, "cloud", "org", "use", "--org", "org-personal").Success(t)
	assertContains(t, changed.Stdout, "Personal default: Projects (org-personal)", "Project link: Projects (org-client)")
	srv.expect(t, "POST /api/cli/orgs/org-personal/sql", 1, "new-token")
	srv.expect(t, "POST /api/cli/orgs/org-client/sql", 1, "new-token")
	srv.expect(t, "POST /api/cli/sql", 0, "")
}

func TestCloudOrganizationsNeverFallBackFromABrokenOrRevokedLink(t *testing.T) {
	srv := organizationServer(t, twoOrganizations)
	env := NewEnv(t)
	env.Run("cloud", "login", "--url", srv.URL, "--no-open", "--org", "org-personal").Success(t)
	repo := env.InitGitRepo("repo", "project", "git@github.com:customer/project.git")
	organizationGit(t, repo, "config", "--local", "--add", "everr.orgId", "org-client")
	organizationGit(t, repo, "config", "--local", "--add", "everr.orgId", "org-personal")
	res := inDirectory(t, env, repo, "cloud", "query", "SELECT 1").Failure(t, 1)
	assertContains(t, res.Stderr, srv.URL, "conflicting everr.orgId values")
	assertContains(t, inDirectory(t, env, repo, "cloud", "query", "SELECT 1", "--org", "org-personal").Success(t).Stdout, `"org-personal"`)
	organizationGit(t, repo, "config", "--local", "--replace-all", "everr.orgId", "")
	res = inDirectory(t, env, repo, "cloud", "query", "SELECT 1").Failure(t, 1)
	assertContains(t, res.Stderr, srv.URL, `invalid organization ID ""`, "everr.orgId")
	inDirectory(t, env, repo, "cloud", "link", "--org", "org-client").Success(t)
	res = inDirectory(t, env, repo, "cloud", "link", "--org", "org-unknown").Failure(t, 1)
	assertContains(t, res.Stderr, srv.URL, "org-unknown", "cloud org list")
	if id := organizationGit(t, repo, "config", "--local", "--get", "everr.orgId"); id != "org-client" {
		t.Fatalf("failed link replaced project with %q", id)
	}
	srv.route("GET /api/cli/account", reply{Body: oneOrganization})
	srv.route("POST /api/cli/orgs/org-client/sql", reply{Status: http.StatusForbidden, Body: `{"error":"Membership removed"}`})
	res = inDirectory(t, env, repo, "cloud", "query", "SELECT 1").Failure(t, 1)
	assertContains(t, res.Stderr, srv.URL, "org-client", "Membership removed")
	assertContains(t, inDirectory(t, env, repo, "cloud", "link", "--check").Failure(t, 1).Stderr, srv.URL, "org-client")
	listing := inDirectory(t, env, repo, "cloud", "org", "list", "--json").Success(t).JSON(t)
	want := []any{map[string]any{"name": "Projects", "id": "org-personal", "isDefault": true}}
	if !reflect.DeepEqual(listing, want) {
		t.Errorf("membership list = %v, want %v", listing, want)
	}
	srv.expect(t, "POST /api/cli/orgs/org-personal/sql", 1, "new-token")
	srv.expect(t, "POST /api/cli/orgs/org-client/sql", 1, "new-token")
	inDirectory(t, env, repo, "cloud", "link", "--org", "org-personal").Success(t)
}

func TestCloudOrganizationsRememberDefaultsByInstallationAndUser(t *testing.T) {
	first := organizationServer(t, twoOrganizations)
	second := organizationServer(t, oneOrganization)
	first.route("POST /api/auth/sign-out", reply{})
	env := NewEnv(t)
	env.Run("cloud", "login", "--url", first.URL+"/", "--no-open", "--org", "org-client").Success(t)
	env.Run("cloud", "logout").Success(t)
	assertContains(t, env.Run("cloud", "org", "list").Failure(t, 1).Stderr, "No active session")
	assertNotContains(t, string(readFile(t, env.SessionPath())), "new-token")
	res := env.Run("cloud", "login", "--url", second.URL, "--no-open").Success(t)
	assertContains(t, res.Stdout, "Personal default: Projects (org-personal)")
	assertContains(t, env.Run("cloud", "query", "SELECT 1").Success(t).Stdout, "org-personal")
	first.route("GET /api/cli/account", reply{Body: strings.Replace(twoOrganizations, `"userId":"alice"`, `"userId":"another-alice"`, 1)})
	res = env.Run("cloud", "login", "--url", first.URL, "--no-open").Success(t)
	assertContains(t, res.Stdout, "cloud org use --org <id>")
	first.route("GET /api/cli/account", reply{Body: twoOrganizations})
	res = env.Run("cloud", "login", "--url", first.URL, "--no-open").Success(t)
	assertContains(t, res.Stdout, "Personal default: Projects (org-client)")
	assertContains(t, env.Run("cloud", "query", "SELECT 1").Success(t).Stdout, "org-client")
	first.expect(t, "POST /api/cli/orgs/org-client/sql", 1, "new-token")
	second.expect(t, "POST /api/cli/orgs/org-personal/sql", 1, "new-token")
}

func TestCloudOrganizationsLoginWithoutAMembership(t *testing.T) {
	srv := organizationServer(t, noOrganizations)
	env := NewEnv(t)
	res := env.Run("cloud", "login", "--url", srv.URL, "--no-open").Success(t)
	assertContains(t, res.Stdout, "Logged in as alice@example.test", "Ask your administrator for an invitation")
	if listing := env.Run("cloud", "org", "list", "--json").Success(t).JSON(t); !reflect.DeepEqual(listing, []any{}) {
		t.Errorf("membership list = %v, want []", listing)
	}
	assertContains(t, env.Run("cloud", "org", "use").Failure(t, 1).Stderr, srv.URL, "ask your administrator for an invitation")
	assertContains(t, env.Run("cloud", "query", "SELECT 1").Failure(t, 1).Stderr, srv.URL, "no organization selected")
}

func TestCloudCommandsRequireLoginAgainForSessionsWithoutAUserID(t *testing.T) {
	srv := organizationServer(t, twoOrganizations)
	env := NewEnv(t)
	repo := env.InitGitRepo("repo", "main", "git@github.com:customer/project.git")
	if err := os.MkdirAll(filepath.Dir(env.SessionPath()), 0o755); err != nil {
		t.Fatal(err)
	}
	old := `{"session":{"api_base_url":"` + srv.URL + `","token":"old-token"},"organization_defaults":{"` + srv.URL + `":{"alice":"org-client"}}}`
	if err := os.WriteFile(env.SessionPath(), []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"cloud", "query", "SELECT 1"},
		{"cloud", "status", "--org", "org-personal"},
		{"cloud", "org", "list"},
		{"cloud", "org", "use", "--org", "org-client"},
		{"cloud", "link", "--org", "org-client"},
		{"resources", "list"},
		{"apply", ".", "--yes"},
	} {
		res := inDirectory(t, env, repo, args...).Failure(t, 1)
		assertContains(t, res.Stderr, srv.URL, "everr cloud login")
	}
	srv.expect(t, "GET /api/cli/account", 0, "")
	srv.expect(t, "GET /api/cli/orgs/org-personal/me", 0, "")
	if got := string(readFile(t, env.SessionPath())); got != old {
		t.Error("old session was modified")
	}
	res := env.Run("cloud", "login", "--no-open").Success(t)
	assertContains(t, res.Stdout, "Personal default: Projects (org-client)")
	assertContains(t, env.Run("cloud", "query", "SELECT 1").Success(t).Stdout, "org-client")
	srv.expect(t, "POST /api/cli/orgs/org-client/sql", 1, "new-token")

	if err := os.WriteFile(env.SessionPath(), []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	srv.route("POST /api/auth/sign-out", reply{})
	env.Run("cloud", "logout").Success(t)
	srv.expect(t, "POST /api/auth/sign-out", 1, "old-token")
	assertNotContains(t, string(readFile(t, env.SessionPath())), "old-token")
}

func TestCloudOrganizationChangeRejectsADifferentAccount(t *testing.T) {
	srv := organizationServer(t, oneOrganization)
	env := NewEnv(t)
	env.WriteSession(srv.URL, "token")
	saved := string(readFile(t, env.SessionPath()))
	res := env.Run("cloud", "org", "use", "--org", "org-personal").Failure(t, 1)
	assertContains(t, res.Stderr, srv.URL, "everr cloud login")
	if got := string(readFile(t, env.SessionPath())); got != saved {
		t.Error("session was modified")
	}
}

func TestCloudLoginRejectsMissingOrInvalidAccountWithoutReplacingSession(t *testing.T) {
	for name, response := range map[string]reply{
		"missing":              {Status: http.StatusNotFound},
		"wrong method":         {Status: http.StatusMethodNotAllowed},
		"not implemented":      {Status: http.StatusNotImplemented},
		"html":                 {ContentType: "text/html", Body: "<html>Not found</html>"},
		"empty user ID":        {Body: strings.Replace(oneOrganization, `"userId":"alice"`, `"userId":""`, 1)},
		"no memberships field": {Body: `{"userId":"alice","name":"Alice","email":"alice@example.test"}`},
	} {
		t.Run(name, func(t *testing.T) {
			srv := organizationServer(t, oneOrganization)
			srv.route("GET /api/cli/account", response)
			env := NewEnv(t)
			env.WriteSession(srv.URL, "old-token")
			saved := string(readFile(t, env.SessionPath()))
			for _, args := range [][]string{{"cloud", "login", "--no-open"}, {"cloud", "org", "list"}} {
				res := env.Run(args...).Failure(t, 1)
				assertContains(t, res.Stderr, srv.URL)
				if response.Status != 0 || response.ContentType == "text/html" {
					assertContains(t, res.Stderr, "check the installation URL", "upgrade the installation")
				}
				if got := string(readFile(t, env.SessionPath())); got != saved {
					t.Error("session was modified")
				}
			}
			srv.expect(t, "GET /api/cli/account", 2, "")
			srv.expect(t, "GET /api/cli/me", 0, "")
		})
	}
}

func TestCloudOrganizationsRejectBrokenGitAndAllowExplicitOverrides(t *testing.T) {
	srv := organizationServer(t, twoOrganizations)
	env := NewEnv(t)
	env.Run("cloud", "login", "--url", srv.URL, "--no-open", "--org", "org-personal").Success(t)
	repo := filepath.Join(env.HomeDir, "broken")
	if err := os.Mkdir(repo, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, ".git"), []byte("gitdir: non-existent\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	res := inDirectory(t, env, repo, "cloud", "query", "SELECT 1").Failure(t, 1)
	assertContains(t, res.Stderr, srv.URL, "could not find the local Git configuration")
	assertContains(t, inDirectory(t, env, repo, "cloud", "query", "SELECT 1", "--org", "org-client").Success(t).Stdout, "org-client")

	repo = env.InitGitRepo("repo", "project", "git@github.com:customer/project.git")
	organizationGit(t, repo, "config", "--local", "everr.orgId", "org-client")
	nested := filepath.Join(repo, "nested")
	if err := os.Mkdir(nested, 0o755); err != nil {
		t.Fatal(err)
	}
	env.Setenv("PATH", env.TempDir)
	res = inDirectory(t, env, nested, "cloud", "query", "SELECT 1").Failure(t, 1)
	assertContains(t, res.Stderr, srv.URL, "Git is required to read the project link")
	assertContains(t, inDirectory(t, env, nested, "cloud", "query", "SELECT 1", "--org", "org-client").Success(t).Stdout, "org-client")
	assertContains(t, env.Run("cloud", "query", "SELECT 1").Success(t).Stdout, "org-personal")
	srv.expect(t, "POST /api/cli/orgs/org-personal/sql", 1, "new-token")
	srv.expect(t, "POST /api/cli/orgs/org-client/sql", 2, "new-token")
}

func TestCloudOrganizationsNeverFallBackWhenGitDoesNotRecognizeACheckout(t *testing.T) {
	srv := organizationServer(t, twoOrganizations)
	env := NewEnv(t)
	env.Run("cloud", "login", "--url", srv.URL, "--no-open", "--org", "org-personal").Success(t)
	repo := env.InitGitRepo("repo", "project", "git@github.com:customer/project.git")
	organizationGit(t, repo, "config", "--local", "everr.orgId", "org-client")
	if err := os.Remove(filepath.Join(repo, ".git", "HEAD")); err != nil {
		t.Fatal(err)
	}
	nested := filepath.Join(repo, "nested")
	if err := os.Mkdir(nested, 0o755); err != nil {
		t.Fatal(err)
	}

	for _, args := range [][]string{
		{"resources", "delete", "dashboard", "cpu"},
		{"cloud", "query", "SELECT 1"},
	} {
		res := inDirectory(t, env, nested, args...).Failure(t, 1)
		assertContains(t, res.Stderr, srv.URL, "could not find the local Git configuration")
	}
	srv.expect(t, "DELETE /api/cli/orgs/org-personal/resources/dashboard/default/cpu", 0, "")
	srv.expect(t, "POST /api/cli/orgs/org-personal/sql", 0, "")

	const endpoint = "DELETE /api/cli/orgs/org-client/resources/dashboard/default/cpu"
	srv.route(endpoint, reply{Body: `{"ok":true}`})
	inDirectory(t, env, nested, "resources", "delete", "dashboard", "cpu", "--org", "org-client").Success(t)
	srv.expect(t, endpoint, 1, "new-token")
}

func TestCloudOrganizationsRejectSkippedNestedCheckout(t *testing.T) {
	srv := organizationServer(t, twoOrganizations)
	env := NewEnv(t)
	env.Run("cloud", "login", "--url", srv.URL, "--no-open", "--org", "org-personal").Success(t)
	outer := env.InitGitRepo("outer", "parent", "git@github.com:customer/parent.git")
	inner := env.InitGitRepo(filepath.Join("outer", "inner"), "project", "git@github.com:customer/project.git")
	organizationGit(t, inner, "config", "--local", "everr.orgId", "org-client")
	nested := filepath.Join(inner, "nested")
	if err := os.Mkdir(nested, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(inner, ".git", "HEAD")); err != nil {
		t.Fatal(err)
	}

	res := inDirectory(t, env, nested, "resources", "delete", "dashboard", "cpu").Failure(t, 1)
	assertContains(t, res.Stderr, srv.URL, "could not find the local Git configuration")
	organizationGit(t, outer, "config", "--local", "everr.orgId", "org-personal")
	res = inDirectory(t, env, nested, "cloud", "query", "SELECT 1").Failure(t, 1)
	assertContains(t, res.Stderr, srv.URL, "could not find the local Git configuration")
	assertContains(t, inDirectory(t, env, nested, "cloud", "query", "SELECT 1", "--org", "org-client").Success(t).Stdout, "org-client")

	env.Setenv("GIT_DIR", filepath.Join(outer, ".git")).Setenv("GIT_WORK_TREE", outer)
	assertContains(t, inDirectory(t, env, nested, "cloud", "query", "SELECT 1").Success(t).Stdout, "org-personal")
}

func TestCloudOrganizationsRejectMissingLocalConfig(t *testing.T) {
	srv := organizationServer(t, twoOrganizations)
	env := NewEnv(t)
	env.Run("cloud", "login", "--url", srv.URL, "--no-open", "--org", "org-personal").Success(t)
	repo := env.InitGitRepo("repo", "project", "git@github.com:customer/project.git")
	organizationGit(t, repo, "config", "--local", "everr.orgId", "org-client")
	if err := os.Remove(filepath.Join(repo, ".git", "config")); err != nil {
		t.Fatal(err)
	}
	res := inDirectory(t, env, repo, "cloud", "query", "SELECT 1").Failure(t, 1)
	assertContains(t, res.Stderr, srv.URL, "could not read everr.orgId", "config")
	assertContains(t, inDirectory(t, env, repo, "cloud", "query", "SELECT 1", "--org", "org-client").Success(t).Stdout, "org-client")
}

func TestCloudOrganizationsNeverRetryUnsupportedScopedRoutes(t *testing.T) {
	srv := organizationServer(t, oneOrganization)
	env := NewEnv(t)
	env.Run("cloud", "login", "--url", srv.URL, "--no-open").Success(t)
	dir := resourceDir(t, env)
	for _, tc := range []struct {
		args     []string
		endpoint string
		response reply
		message  string
	}{
		{[]string{"cloud", "query", "SELECT 1"}, "POST /api/cli/orgs/org-personal/sql", reply{Status: http.StatusNotFound}, "404"},
		{[]string{"apply", ".", "--yes"}, "POST /api/cli/orgs/org-personal/apply", reply{Status: http.StatusMethodNotAllowed}, "405"},
		{[]string{"resources", "delete", "dashboard", "cpu"}, "DELETE /api/cli/orgs/org-personal/resources/dashboard/default/cpu", reply{ContentType: "text/html; charset=utf-8", Body: "<html>Not found</html>"}, "HTML"},
		{[]string{"resources", "adopt", "dashboard", "cpu", "--yes"}, "POST /api/cli/orgs/org-personal/resources/dashboard/default/cpu/adopt", reply{Status: http.StatusNotImplemented}, "501"},
	} {
		srv.route(tc.endpoint, tc.response)
		res := inDirectory(t, env, dir, tc.args...).Failure(t, 1)
		assertContains(t, res.Stderr, srv.URL, "org-personal", tc.message, "check the installation URL", "upgrade the installation")
		srv.expect(t, tc.endpoint, 1, "new-token")
	}
	srv.expect(t, "GET /api/cli/account", 1, "new-token")
	srv.expect(t, "POST /api/apply", 0, "")
}

func TestCloudOrganizationsRejectNullResponses(t *testing.T) {
	srv := newCloudServer(t, map[string]reply{
		"GET /api/cli/orgs/org-1/resources":                       {Body: "null"},
		"GET /api/cli/orgs/org-1/resources/dashboard/default/cpu": {Body: "null"},
		"POST /api/cli/orgs/org-1/sql":                            {Body: "null"},
	})
	env := NewEnv(t)
	env.WriteSession(srv.URL, "token")
	for _, args := range [][]string{{"resources", "list"}, {"resources", "show", "dashboard", "cpu"}, {"cloud", "query", "SELECT 1"}} {
		res := env.Run(args...).Failure(t, 1)
		if res.Stdout != "" {
			t.Errorf("%v returned %q", args, res.Stdout)
		}
	}
}

func TestCloudOrganizationsRejectMismatchedStatusAndApplyResponses(t *testing.T) {
	srv := organizationServer(t, oneOrganization)
	env := NewEnv(t)
	env.Run("cloud", "login", "--url", srv.URL, "--no-open").Success(t)
	srv.route("GET /api/cli/orgs/org-personal/me", reply{Body: `{"name":"Alice","email":"alice@example.test","userId":"alice","organizationId":"org-1","organizationName":"Other"}`})
	const endpoint = "POST /api/cli/orgs/org-personal/apply"
	srv.route(endpoint, reply{Body: applyPlan})
	for _, args := range [][]string{{"cloud", "status"}, {"apply", resourceDir(t, env), "--yes"}} {
		res := env.Run(args...).Failure(t, 1)
		assertContains(t, res.Stderr, srv.URL, "org-personal", "org-1")
	}
	srv.expect(t, endpoint, 1, "new-token")
}

func TestCloudOrganizationsRejectResourcePathDelimitersBeforeRequests(t *testing.T) {
	srv := organizationServer(t, oneOrganization)
	env := NewEnv(t)
	env.Run("cloud", "login", "--url", srv.URL, "--no-open").Success(t)
	for _, tc := range []struct {
		args []string
		part string
	}{
		{[]string{"show", "dashboard", "cpu?kind=alert"}, "slug"},
		{[]string{"show", "dashboard", "cpu#fragment"}, "slug"},
		{[]string{"delete", "dashboard", "cpu", "--project", "../org-client"}, "project"},
		{[]string{"adopt", "dashboard", "%2e%2e", "--yes"}, "slug"},
	} {
		res := env.Run(append([]string{"resources"}, tc.args...)...).Failure(t, 2)
		assertContains(t, res.Stderr, "invalid resource "+tc.part)
	}
}

func TestCloudOrganizationsNeverRetryAFailedWriteAfterPlanning(t *testing.T) {
	srv := organizationServer(t, oneOrganization)
	env := NewEnv(t)
	env.Run("cloud", "login", "--url", srv.URL, "--no-open").Success(t)
	const endpoint = "POST /api/cli/orgs/org-personal/apply"
	srv.route(endpoint, reply{
		Body: strings.Replace(applyPlan, "org-1", "org-personal", 1),
		BeforeReply: func(context.Context) {
			srv.route(endpoint, reply{Status: http.StatusNotFound})
		},
	})

	res := inDirectory(t, env, resourceDir(t, env), "apply", ".", "--yes").Failure(t, 1)
	assertContains(t, res.Stderr, srv.URL, "org-personal", "404", "upgrade the installation")
	srv.expect(t, endpoint, 2, "new-token")
	srv.expect(t, "POST /api/apply", 0, "")
}

func TestCloudOrganizationsKeepBothApplyPassesOnTheirOriginalTarget(t *testing.T) {
	srv := organizationServer(t, twoOrganizations)
	env := NewEnv(t)
	env.Run("cloud", "login", "--url", srv.URL, "--no-open", "--org", "org-personal").Success(t)
	planStarted := make(chan struct{}, 2)
	releasePlan := make(chan struct{})
	const endpoint = "POST /api/cli/orgs/org-personal/apply"
	srv.route(endpoint, reply{
		Body: strings.Replace(applyPlan, "org-1", "org-personal", 1),
		BeforeReply: func(ctx context.Context) {
			planStarted <- struct{}{}
			select {
			case <-releasePlan:
			case <-ctx.Done():
			}
		},
	})
	cmd := env.Command("apply", ".", "--yes")
	cmd.Dir = resourceDir(t, env)
	finish := StartCmd(t, cmd)
	select {
	case <-planStarted:
	case <-time.After(5 * time.Second):
		close(releasePlan)
		t.Fatalf("apply never made a scoped plan request: %+v", finish())
	}
	changed := env.Run("cloud", "org", "use", "--org", "org-client")
	close(releasePlan)
	changed.Success(t)
	finish().Success(t)
	srv.expect(t, endpoint, 2, "new-token")
	for i, r := range srv.requests(endpoint) {
		var body struct {
			DryRun bool `json:"dryRun"`
		}
		if err := json.Unmarshal([]byte(r.Body), &body); err != nil || body.DryRun != (i == 0) {
			t.Errorf("apply pass %d sent %s: %v", i, r.Body, err)
		}
	}
	assertContains(t, env.Run("cloud", "query", "SELECT 1").Success(t).Stdout, "org-client")
	srv.expect(t, "POST /api/cli/orgs/org-client/apply", 0, "")
	srv.expect(t, "POST /api/apply", 0, "")
}

func TestCloudOrganizationsKeepConcurrentQueriesOnTheirExplicitTargets(t *testing.T) {
	srv := organizationServer(t, twoOrganizations)
	env := NewEnv(t)
	env.Run("cloud", "login", "--url", srv.URL, "--no-open", "--org", "org-personal").Success(t)
	started := make(chan string, 2)
	release := make(chan struct{})
	for _, id := range []string{"org-personal", "org-client"} {
		srv.route("POST /api/cli/orgs/"+id+"/sql", reply{
			Body: `{"data":"` + id + `"}` + "\n",
			BeforeReply: func(ctx context.Context) {
				started <- id
				select {
				case <-release:
				case <-ctx.Done():
				}
			},
		})
	}
	personal := StartCmd(t, env.Command("cloud", "query", "SELECT 1", "--org", "org-personal"))
	client := StartCmd(t, env.Command("cloud", "query", "SELECT 1", "--org", "org-client"))
	seen := map[string]bool{}
	deadline := time.After(5 * time.Second)
	for range 2 {
		select {
		case id := <-started:
			seen[id] = true
		case <-deadline:
			close(release)
			t.Fatalf("queries did not reach both organizations: %v; results %+v, %+v", seen, personal(), client())
		}
	}
	changed := env.Run("cloud", "org", "use", "--org", "org-client")
	close(release)
	changed.Success(t)
	assertContains(t, personal().Success(t).Stdout, "org-personal")
	assertContains(t, client().Success(t).Stdout, "org-client")
	srv.expect(t, "POST /api/cli/orgs/org-personal/sql", 1, "new-token")
	srv.expect(t, "POST /api/cli/orgs/org-client/sql", 1, "new-token")
}

func TestCloudOrganizationsRespectAPIKeyTargetsAndIgnorePersonalDefaults(t *testing.T) {
	srv := organizationServer(t, twoOrganizations)
	env := NewEnv(t)
	env.Run("cloud", "login", "--url", srv.URL, "--no-open", "--org", "org-personal").Success(t)
	env.Setenv("EVERR_API_KEY", "ek_client")
	srv.route("POST /api/apply", reply{Body: applyPlan})
	srv.route("POST /api/cli/orgs/org-personal/apply", reply{Status: http.StatusForbidden, Body: `{"error":"Key belongs to another organization"}`})
	srv.route("POST /api/cli/orgs/org-client/apply", reply{Body: strings.Replace(applyPlan, "org-1", "org-client", 1)})
	dir := resourceDir(t, env)
	inDirectory(t, env, dir, "apply", ".", "--dry-run").Success(t)
	res := inDirectory(t, env, dir, "apply", ".", "--preview", "test", "--org", "org-personal").Failure(t, 1)
	assertContains(t, res.Stderr, srv.URL, "org-personal", "Key belongs to another organization")
	repo := env.InitGitRepo("repo", "project", "git@github.com:customer/project.git")
	organizationGit(t, repo, "config", "--local", "everr.orgId", "org-client")
	inDirectory(t, env, repo, "apply", dir, "--dry-run").Success(t)
	srv.expect(t, "POST /api/apply", 1, "ek_client")
	srv.expect(t, "POST /api/cli/orgs/org-personal/apply", 1, "ek_client")
	srv.expect(t, "POST /api/cli/orgs/org-client/apply", 1, "ek_client")
	srv.expect(t, "GET /api/cli/account", 1, "new-token")
}

func TestCloudOrganizationsScopeResourcesAndRecordings(t *testing.T) {
	srv := organizationServer(t, twoOrganizations)
	env := NewEnv(t)
	env.Run("cloud", "login", "--url", srv.URL, "--no-open", "--org", "org-personal").Success(t)
	srv.route("GET /api/cli/orgs/org-personal/resources/dashboard/default/cpu", reply{Body: `{"name":"cpu","description":"personal"}`})
	srv.route("GET /api/cli/orgs/org-client/resources/dashboard/default/cpu", reply{Body: `{"name":"cpu","description":"client"}`})
	srv.route("GET /api/cli/orgs/org-client/resources", reply{Body: resourceList})
	srv.route("DELETE /api/cli/orgs/org-client/resources/dashboard/default/cpu", reply{Body: `{"ok":true}`})
	srv.route("POST /api/cli/orgs/org-client/resources/dashboard/default/cpu/adopt", reply{Body: `{"kind":"dashboard","project":"default","slug":"cpu","repoid":"test-repo","alreadyOwned":false}`})
	srv.route("GET /api/cli/orgs/org-client/recordings/segments", reply{Body: segmentsBody(t, readMs, "Client checkout")})
	assertContains(t, env.Run("resources", "show", "dashboard", "cpu", "--json").Success(t).Stdout, `"personal"`)
	assertContains(t, env.Run("resources", "show", "dashboard", "cpu", "--json", "--org", "org-client").Success(t).Stdout, `"client"`)
	env.Run("resources", "list", "--org", "org-client").Success(t)
	env.Run("resources", "delete", "dashboard", "cpu", "--org", "org-client").Success(t)
	inDirectory(t, env, resourceDir(t, env), "resources", "adopt", "dashboard", "cpu", "--yes", "--org", "org-client").Success(t)
	out := env.Run("cloud", "recording", "show", "--stream", "s", "--at", "1794651701730", "--org", "org-client").Success(t)
	assertContains(t, out.Stdout, "Client checkout")
}
