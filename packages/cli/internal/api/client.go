// Package api is the HTTP client for the Everr API.
package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/trace"

	"github.com/everr-labs/everr/packages/cli/internal/build"
	"github.com/everr-labs/everr/packages/cli/internal/internaltelemetry"
	"github.com/everr-labs/everr/packages/cli/internal/session"
)

// Client calls the Everr API with a bearer credential.
type Client struct {
	http         *http.Client
	baseURL      string
	bearer       string
	organization string
	// A rejected API key cannot be fixed by `cloud login`, so some endpoints
	// report a 401 differently for it.
	apiKey bool
	// The most a recording read may take, header and body.
	recordingTimeout time.Duration
}

// FromSession builds a client for a saved login.
func FromSession(s session.Session) (*Client, error) {
	return fromBearer(s.APIBaseURL, s.Token, false)
}

// FromToken builds a client for a raw API key (EVERR_API_KEY in CI).
func FromToken(apiBaseURL, token string) (*Client, error) {
	return fromBearer(apiBaseURL, token, true)
}

func fromBearer(apiBaseURL, token string, apiKey bool) (*Client, error) {
	bearer := "Bearer " + token
	if !validHeaderValue(bearer) {
		return nil, errors.New("invalid token for Authorization header")
	}
	baseURL := strings.TrimRight(apiBaseURL, "/")
	return &Client{
		http:    NoRedirectHTTPClient(),
		baseURL: baseURL,
		bearer:  bearer,
		apiKey:  apiKey,

		recordingTimeout: recordingTimeout,
	}, nil
}

// NoRedirectHTTPClient returns redirects as responses instead of following
// them, so a credential is never replayed to another origin.
func NoRedirectHTTPClient() *http.Client {
	return &http.Client{
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

func validHeaderValue(v string) bool {
	for i := 0; i < len(v); i++ {
		if c := v[i]; (c < 0x20 && c != '\t') || c == 0x7f {
			return false
		}
	}
	return true
}

// BaseURL is the installation URL without a trailing slash.
func (c *Client) BaseURL() string { return c.baseURL }

// ForOrganization returns a client whose scoped requests always carry id.
func (c *Client) ForOrganization(id string) *Client {
	scoped := *c
	scoped.organization = id
	return &scoped
}

// PrintTarget writes the installation URL to stderr.
func (c *Client) PrintTarget() {
	if c.organization != "" {
		fmt.Fprintf(os.Stderr, "Target: %s (%s)\n", c.baseURL, c.organization)
		return
	}
	fmt.Fprintf(os.Stderr, "Target: %s\n", c.baseURL)
}

func (c *Client) newOrganizationRequest(ctx context.Context, method, path string, query url.Values, body io.Reader, contentType string) (*http.Request, error) {
	if c.organization == "" {
		// In CI, a key can supply the organization for apply.
		if c.apiKey && path == "/apply" {
			return c.newRequest(ctx, method, "/api/apply", query, body, contentType)
		}
		return nil, fmt.Errorf("no organization selected on %s", c.baseURL)
	}
	return c.newRequest(ctx, method, "/api/cli/orgs/"+url.PathEscape(c.organization)+path, query, body, contentType)
}

func (c *Client) newRequest(ctx context.Context, method, path string, query url.Values, body io.Reader, contentType string) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, body)
	if err != nil {
		return nil, err
	}
	if len(query) > 0 {
		req.URL.RawQuery = query.Encode()
	}
	req.Header.Set("Authorization", c.bearer)
	req.Header.Set("User-Agent", build.UserAgent())
	req.Header.Set("Content-Type", contentType)
	otel.GetTextMapPropagator().Inject(ctx, propagation.HeaderCarrier(req.Header))
	return req, nil
}

func jsonBody(value any) (io.Reader, error) {
	data, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	return bytes.NewReader(data), nil
}

// sendChecked sends req and maps a non-2xx status to an error carrying the
// response body. requestErr prefixes transport failures; statusContext
// prefixes status failures.
func (c *Client) sendChecked(req *http.Request, requestErr, statusContext string) (*http.Response, error) {
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", requestErr, err)
	}
	if !success(resp.StatusCode) {
		text := readBodyText(resp)
		return nil, c.organizationError(resp.StatusCode, httpStatusError(resp.StatusCode, text, statusContext))
	}
	if err := c.checkResponseType(resp); err != nil {
		return nil, err
	}
	return resp, nil
}

func success(status int) bool { return status >= 200 && status < 300 }

func readBodyText(resp *http.Response) string {
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return "<failed to read body>"
	}
	return string(data)
}

func httpStatusError(status int, text, context string) error {
	if status == http.StatusUnauthorized {
		return fmt.Errorf("Session expired. Run `%s cloud login` to re-authenticate.", build.CommandName())
	}
	if strings.HasPrefix(strings.TrimSpace(text), "<") {
		text = boundedErrorBody(text)
	}
	err := fmt.Errorf("%s failed with %s: %s", context, StatusString(status), text)
	// A missing resource is a regular JSON 404, not a missing API route.
	if status == http.StatusMethodNotAllowed || status == http.StatusNotImplemented ||
		(status == http.StatusNotFound && !json.Valid([]byte(text))) {
		return fmt.Errorf("%w\nPlease check the installation URL and upgrade the installation if needed.", err)
	}
	return err
}

func (c *Client) organizationError(status int, err error) error {
	if c.organization == "" {
		return err
	}
	if status == http.StatusForbidden && !c.apiKey {
		err = fmt.Errorf("%w\nReview your memberships with `%s cloud org list`.", err, build.CommandName())
	}
	return fmt.Errorf("organization %q on %s: %w", c.organization, c.baseURL, err)
}

func (c *Client) checkResponseType(resp *http.Response) error {
	mediaType, _, _ := strings.Cut(resp.Header.Get("Content-Type"), ";")
	if !strings.EqualFold(strings.TrimSpace(mediaType), "text/html") {
		return nil
	}
	resp.Body.Close()
	return c.organizationError(resp.StatusCode, errors.New("received an HTML page instead of an API response; check the installation URL and upgrade the installation if needed"))
}

// StatusString formats a status code like "500 Internal Server Error".
func StatusString(status int) string {
	text := http.StatusText(status)
	if text == "" {
		text = "<unknown status code>"
	}
	return fmt.Sprintf("%d %s", status, text)
}

func decodeJSON(resp *http.Response, target any, errContext string) error {
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err == nil {
		if bytes.Equal(bytes.TrimSpace(data), []byte("null")) {
			return fmt.Errorf("%s: unexpected null response", errContext)
		}
		err = json.Unmarshal(data, target)
	}
	if err != nil {
		return fmt.Errorf("%s: %w", errContext, err)
	}
	return nil
}

func (c *Client) getOrganizationJSON(ctx context.Context, path string, query url.Values, target any) error {
	req, err := c.newOrganizationRequest(ctx, http.MethodGet, path, query, nil, "application/json")
	if err != nil {
		return err
	}
	resp, err := c.sendChecked(req, "CLI API request failed", "CLI API request")
	if err != nil {
		return err
	}
	return decodeJSON(resp, target, "failed to decode CLI API response as JSON")
}

// GetAccount returns the signed-in user and their current memberships.
func (c *Client) GetAccount(ctx context.Context) (*AccountResponse, error) {
	req, err := c.newRequest(ctx, http.MethodGet, "/api/cli/account", nil, nil, "application/json")
	if err != nil {
		return nil, err
	}
	resp, err := c.sendChecked(req, "CLI account request failed", "CLI account request")
	if err != nil {
		return nil, err
	}
	var out AccountResponse
	if err := decodeJSON(resp, &out, "failed to decode CLI account response"); err != nil {
		return nil, err
	}
	return &out, nil
}

// Logout revokes the session. An already-invalid session counts as revoked.
func (c *Client) Logout(ctx context.Context) error {
	body, _ := jsonBody(map[string]any{})
	req, err := c.newRequest(ctx, http.MethodPost, "/api/auth/sign-out", nil, body, "application/json")
	if err != nil {
		return err
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	resp.Body.Close()
	if success(resp.StatusCode) || resp.StatusCode == http.StatusUnauthorized {
		return nil
	}
	return fmt.Errorf("Could not revoke session: %s", StatusString(resp.StatusCode))
}

// Apply reconciles the desired as-code state.
func (c *Client) Apply(ctx context.Context, request *ApplyRequest) (*ApplySummary, error) {
	body, err := jsonBody(request)
	if err != nil {
		return nil, err
	}
	req, err := c.newOrganizationRequest(ctx, http.MethodPost, "/apply", nil, body, "application/json")
	if err != nil {
		return nil, err
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("apply request failed: %w", err)
	}
	if !success(resp.StatusCode) {
		text := readBodyText(resp)
		if resp.StatusCode == http.StatusUnauthorized && c.apiKey {
			return nil, c.organizationError(resp.StatusCode, errors.New("apply was rejected (401 Unauthorized): the API key (EVERR_API_KEY, "+
				"or the deprecated EVERR_API_TOKEN) is missing, invalid, or not "+
				"authorized to apply resources in this organization."))
		}
		return nil, c.organizationError(resp.StatusCode, httpStatusError(resp.StatusCode, text, "apply"))
	}
	if err := c.checkResponseType(resp); err != nil {
		return nil, err
	}
	var summary ApplySummary
	if err := decodeJSON(resp, &summary, "failed to decode apply response"); err != nil {
		return nil, err
	}
	if c.organization != "" && summary.Organization.ID != c.organization {
		return nil, fmt.Errorf("apply on %s returned organization %q for target %q", c.baseURL, summary.Organization.ID, c.organization)
	}
	return &summary, nil
}

func (c *Client) GetMe(ctx context.Context) (*MeResponse, error) {
	var out MeResponse
	if err := c.getOrganizationJSON(ctx, "/me", nil, &out); err != nil {
		return nil, err
	}
	if out.OrganizationID != c.organization {
		return nil, fmt.Errorf("status on %s returned organization %q for target %q", c.baseURL, out.OrganizationID, c.organization)
	}
	return &out, nil
}

// PostSQL runs sql and returns the NDJSON response body.
func (c *Client) PostSQL(ctx context.Context, sql string) (_ string, err error) {
	// A client span whose context is injected into the request, so the
	// server continues this trace (CLI, server, ClickHouse).
	ctx, span := otel.Tracer("everr_api").Start(ctx, "POST /api/cli/orgs/{orgId}/sql",
		trace.WithSpanKind(trace.SpanKindClient),
		trace.WithAttributes(attribute.String("http.request.method", http.MethodPost)),
	)
	defer func() {
		if err != nil {
			// Errors carry the server's response, which often repeats the
			// query, so release builds export a fixed message.
			span.SetStatus(codes.Error, internaltelemetry.CommandError(err))
		}
		span.End()
	}()

	req, err := c.newOrganizationRequest(ctx, http.MethodPost, "/sql", nil, strings.NewReader(sql), "text/plain")
	if err != nil {
		return "", err
	}
	resp, err := c.sendChecked(req, "CLI SQL request failed", "CLI SQL")
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	span.SetAttributes(attribute.Int("http.response.status_code", resp.StatusCode))
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", fmt.Errorf("failed to read CLI SQL response body: %w", err)
	}
	// A successful query returns zero or more rows, each a JSON object.
	if trimmed := bytes.TrimSpace(data); len(trimmed) != 0 && trimmed[0] != '{' {
		return "", c.organizationError(resp.StatusCode, errors.New("expected NDJSON rows from the SQL API; check the installation URL"))
	}
	return string(data), nil
}

// recordingTimeout is how long a recording read may take. It can be large, and
// a stalled connection would otherwise hold the command open.
const recordingTimeout = 2 * time.Minute

// maxRecordingBytes is the most a segments response may hold, decompressed.
// The server refuses a read over 32 MiB of Segment bodies; their JSON escaping
// can grow them.
const maxRecordingBytes = 256 << 20

// RecordingSegments returns the body of GET /api/cli/orgs/{orgId}/recordings/segments: the
// Segments of the page of a recorded visit just after `at` (see
// internal/recording). The transport asks for gzip and undoes it; the body is
// capped at maxRecordingBytes.
func (c *Client) RecordingSegments(ctx context.Context, stream, at string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, c.recordingTimeout)
	defer cancel()
	tooSlow := func(err error) error {
		if errors.Is(err, context.DeadlineExceeded) {
			return fmt.Errorf("The Recording read took over %s. Retry.", c.recordingTimeout)
		}
		return err
	}
	query := url.Values{"stream": {stream}, "at": {at}}
	req, err := c.newOrganizationRequest(ctx, http.MethodGet, "/recordings/segments", query, nil, "application/json")
	if err != nil {
		return nil, err
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, tooSlow(fmt.Errorf("CLI recording request failed: %w", err))
	}
	defer resp.Body.Close()
	if !success(resp.StatusCode) {
		text, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		return nil, c.organizationError(resp.StatusCode, recordingStatusError(resp.StatusCode, string(text)))
	}
	if err := c.checkResponseType(resp); err != nil {
		return nil, err
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxRecordingBytes+1))
	if err != nil {
		return nil, tooSlow(fmt.Errorf("failed to read CLI recording response: %w", err))
	}
	if len(data) > maxRecordingBytes {
		return nil, fmt.Errorf("The page needs over %d MiB of Segments to read. Continue with the timeline.", maxRecordingBytes>>20)
	}
	return data, nil
}

// recordingStatusError: a 401 asks to log in again, like every command. A
// JSON body with a `message` shows that message and nothing else: it is the
// server's own words and already names the next flag to try. Any other body
// (an HTML 500, a proxy error, an older server without the route) is shown as
// one bounded line, and a 404 of that kind adds an upgrade hint.
func recordingStatusError(status int, body string) error {
	if status == http.StatusUnauthorized {
		return httpStatusError(status, body, "CLI recording request")
	}
	var answer struct {
		Message *string `json:"message"`
	}
	if json.Unmarshal([]byte(body), &answer) == nil && answer.Message != nil {
		return errors.New(*answer.Message)
	}
	if status == http.StatusNotFound {
		return fmt.Errorf("CLI recording request failed with %s: %s\nThis installation may predate `%s cloud recording`: upgrade it, then retry.", StatusString(status), boundedErrorBody(body), build.CommandName())
	}
	return httpStatusError(status, boundedErrorBody(body), "CLI recording request")
}

// boundedErrorBody gives a non-JSON error body as at most one short line: an
// HTML error page can be tens of KB, and the reader is often an agent paying
// for every byte.
func boundedErrorBody(body string) string {
	const maxChars = 300
	body = strings.TrimSpace(body)
	if strings.HasPrefix(body, "<") {
		return fmt.Sprintf("an HTML error page (%d bytes, not shown)", len(body))
	}
	line := strings.Join(strings.Fields(body), " ")
	if runes := []rune(line); len(runes) > maxChars {
		return string(runes[:maxChars]) + "..."
	}
	return line
}

// ListResources lists live resources, filtered by kind when it is not empty
// and by repoid when it is not nil; an empty repoid selects resources created
// in the UI.
func (c *Client) ListResources(ctx context.Context, kind string, repoid *string) ([]ResourceSummary, error) {
	query := url.Values{}
	if kind != "" {
		query.Set("kind", kind)
	}
	if repoid != nil {
		query.Set("repoid", *repoid)
	}
	var out []ResourceSummary
	if err := c.getOrganizationJSON(ctx, "/resources", query, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// GetResource returns one resource's document.
func (c *Client) GetResource(ctx context.Context, kind, project, slug string) (json.RawMessage, error) {
	path, err := resourcePath(kind, project, slug)
	if err != nil {
		return nil, err
	}
	var out json.RawMessage
	err = c.getOrganizationJSON(ctx, path, nil, &out)
	return out, err
}

func (c *Client) DeleteResource(ctx context.Context, kind, project, slug string) error {
	path, err := resourcePath(kind, project, slug)
	if err != nil {
		return err
	}
	req, err := c.newOrganizationRequest(ctx, http.MethodDelete, path, nil, nil, "application/json")
	if err != nil {
		return err
	}
	resp, err := c.sendChecked(req, "delete resource request failed", "delete resource")
	if err != nil {
		return err
	}
	var result struct {
		OK bool `json:"ok"`
	}
	if err := decodeJSON(resp, &result, "failed to decode delete response"); err != nil {
		return err
	}
	if !result.OK {
		return fmt.Errorf("the server did not confirm deletion of %s/%s/%s", kind, project, slug)
	}
	return nil
}

// AdoptResource moves a live resource's ownership to repoid.
func (c *Client) AdoptResource(ctx context.Context, kind, project, slug, repoid string) (*AdoptOutcome, error) {
	path, err := resourcePath(kind, project, slug)
	if err != nil {
		return nil, err
	}
	body, err := jsonBody(map[string]string{"repoid": repoid})
	if err != nil {
		return nil, err
	}
	req, err := c.newOrganizationRequest(ctx, http.MethodPost, path+"/adopt", nil, body, "application/json")
	if err != nil {
		return nil, err
	}
	resp, err := c.sendChecked(req, "adopt resource request failed", "adopt resource")
	if err != nil {
		return nil, err
	}
	var out AdoptOutcome
	if err := decodeJSON(resp, &out, "failed to decode adopt response"); err != nil {
		return nil, err
	}
	return &out, nil
}

// ValidateResourceTarget makes sure each resource identifier fits one URL segment.
func ValidateResourceTarget(kind, project, slug string) error {
	for _, segment := range []struct{ field, value string }{{"kind", kind}, {"project", project}, {"slug", slug}} {
		if segment.value == "" || segment.value == "." || segment.value == ".." || strings.ContainsAny(segment.value, "/\\%?#;") {
			return fmt.Errorf("invalid resource %s %q; supply a single path segment", segment.field, segment.value)
		}
	}
	return nil
}

func resourcePath(kind, project, slug string) (string, error) {
	if err := ValidateResourceTarget(kind, project, slug); err != nil {
		return "", err
	}
	return "/resources/" + url.PathEscape(kind) + "/" + url.PathEscape(project) + "/" + url.PathEscape(slug), nil
}
