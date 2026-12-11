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
	baseEndpoint string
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
		http:         NoRedirectHTTPClient(),
		baseURL:      baseURL,
		baseEndpoint: baseURL + "/api/cli",
		bearer:       bearer,
		apiKey:       apiKey,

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
	scoped.baseEndpoint = c.baseURL + "/api/cli/orgs/" + url.PathEscape(id)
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

func (c *Client) newRequest(ctx context.Context, method, rawURL string, query url.Values, body io.Reader, contentType string) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, method, rawURL, body)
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
	if err := c.checkScopedResponse(resp); err != nil {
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

type statusError struct {
	status  int
	message string
}

func (e *statusError) Error() string { return e.message }

func httpStatusError(status int, text, context string) error {
	message := fmt.Sprintf("%s failed with %s: %s", context, StatusString(status), text)
	if status == http.StatusUnauthorized {
		message = fmt.Sprintf("Session expired. Run `%s cloud login` to re-authenticate.", build.CommandName())
	}
	return &statusError{status: status, message: message}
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

func (c *Client) checkScopedResponse(resp *http.Response) error {
	if c.organization == "" || !htmlResponse(resp) {
		return nil
	}
	resp.Body.Close()
	return fmt.Errorf("%s returned an HTML page for organization %q; check the installation URL and upgrade the installation if it predates organization selection", c.baseURL, c.organization)
}

func htmlResponse(resp *http.Response) bool {
	mediaType, _, _ := strings.Cut(resp.Header.Get("Content-Type"), ";")
	return strings.EqualFold(strings.TrimSpace(mediaType), "text/html")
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
		err = json.Unmarshal(data, target)
	}
	if err != nil {
		return fmt.Errorf("%s: %w", errContext, err)
	}
	return nil
}

func (c *Client) get(ctx context.Context, endpoint string, query url.Values, target any) error {
	req, err := c.newRequest(ctx, http.MethodGet, endpoint, query, nil, "application/json")
	if err != nil {
		return err
	}
	resp, err := c.sendChecked(req, "CLI API request failed", "CLI API request")
	if err != nil {
		return err
	}
	return decodeJSON(resp, target, "failed to decode CLI API response as JSON")
}

// GetAccount discovers the available memberships. A nil response and nil error
// means the installation predates account discovery.
func (c *Client) GetAccount(ctx context.Context) (*AccountResponse, error) {
	var out AccountResponse
	supported, err := c.discover(ctx, "account", true, &out)
	if !supported || err != nil {
		return nil, err
	}
	return &out, nil
}

// RequireOrganizationSelection checks whether the installation can verify a target.
func (c *Client) RequireOrganizationSelection(ctx context.Context) error {
	var out struct {
		OrganizationSelection bool `json:"organizationSelection"`
	}
	if _, err := c.discover(ctx, "capabilities", false, &out); err != nil {
		return fmt.Errorf("checking organization selection on %s: %w", c.baseURL, err)
	}
	if !out.OrganizationSelection {
		return fmt.Errorf("%s does not support selecting an organization; upgrade the installation before retrying", c.baseURL)
	}
	return nil
}

func (c *Client) discover(ctx context.Context, endpoint string, authenticated bool, target any) (bool, error) {
	req, err := c.newRequest(ctx, http.MethodGet, c.baseURL+"/api/cli/"+endpoint, nil, nil, "application/json")
	if err != nil {
		return false, err
	}
	if !authenticated {
		req.Header.Del("Authorization")
	}
	resp, err := c.sendChecked(req, "CLI "+endpoint+" request failed", "CLI "+endpoint+" request")
	if unsupportedEndpoint(err) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if htmlResponse(resp) {
		resp.Body.Close()
		return false, nil
	}
	return true, decodeJSON(resp, target, "failed to decode CLI "+endpoint+" response as JSON")
}

func unsupportedEndpoint(err error) bool {
	status, ok := errors.AsType[*statusError](err)
	return ok && (status.status == http.StatusNotFound || status.status == http.StatusMethodNotAllowed || status.status == http.StatusNotImplemented)
}

// Logout revokes the session. An already-invalid session counts as revoked.
func (c *Client) Logout(ctx context.Context) error {
	body, _ := jsonBody(map[string]any{})
	req, err := c.newRequest(ctx, http.MethodPost, c.baseURL+"/api/auth/sign-out", nil, body, "application/json")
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
	endpoint := c.baseURL + "/api/apply"
	if c.organization != "" {
		// The installation can change while the user reviews the plan.
		// Recheck support without resolving a different target.
		if !request.DryRun {
			if err := c.RequireOrganizationSelection(ctx); err != nil {
				return nil, err
			}
		}
		endpoint = c.baseEndpoint + "/apply"
	}
	req, err := c.newRequest(ctx, http.MethodPost, endpoint, nil, body, "application/json")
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
	if err := c.checkScopedResponse(resp); err != nil {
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
	if err := c.get(ctx, c.baseEndpoint+"/me", nil, &out); err != nil {
		return nil, err
	}
	if c.organization != "" && out.OrganizationID != c.organization {
		return nil, fmt.Errorf("status on %s returned organization %q for target %q", c.baseURL, out.OrganizationID, c.organization)
	}
	return &out, nil
}

// PostSQL runs sql and returns the NDJSON response body.
func (c *Client) PostSQL(ctx context.Context, sql string) (_ string, err error) {
	// A client span whose context is injected into the request, so the
	// server continues this trace (CLI, server, ClickHouse).
	spanName := "POST /api/cli/sql"
	if c.organization != "" {
		spanName = "POST /api/cli/orgs/{orgId}/sql"
	}
	ctx, span := otel.Tracer("everr_api").Start(ctx, spanName,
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

	req, err := c.newRequest(ctx, http.MethodPost, c.baseEndpoint+"/sql", nil, strings.NewReader(sql), "text/plain")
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
	return string(data), nil
}

// recordingTimeout is how long a recording read may take. It can be large, and
// a stalled connection would otherwise hold the command open.
const recordingTimeout = 2 * time.Minute

// maxRecordingBytes is the most a segments response may hold, decompressed.
// The server refuses a read over 32 MiB of Segment bodies; their JSON escaping
// can grow them.
const maxRecordingBytes = 256 << 20

// RecordingSegments returns the body of GET /api/cli/recordings/segments: the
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
	req, err := c.newRequest(ctx, http.MethodGet, c.baseEndpoint+"/recordings/segments", query, nil, "application/json")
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
	if err := c.checkScopedResponse(resp); err != nil {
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
	err := httpStatusError(status, boundedErrorBody(body), "CLI recording request")
	switch {
	case status == http.StatusNotFound:
		return fmt.Errorf("%w\nThis installation may predate `%s cloud recording`: upgrade it, then retry.", err, build.CommandName())
	case status >= 500:
		// The CLI middleware answers a bad or expired token with a 500 today.
		return fmt.Errorf("%w\nIf the session expired, run `%s cloud login`, then retry.", err, build.CommandName())
	}
	return err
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
	if err := c.get(ctx, c.baseEndpoint+"/resources", query, &out); err != nil {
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
	err = c.get(ctx, c.baseEndpoint+path, nil, &out)
	return out, err
}

func (c *Client) DeleteResource(ctx context.Context, kind, project, slug string) error {
	path, err := resourcePath(kind, project, slug)
	if err != nil {
		return err
	}
	req, err := c.newRequest(ctx, http.MethodDelete, c.baseEndpoint+path, nil, nil, "application/json")
	if err != nil {
		return err
	}
	resp, err := c.sendChecked(req, "delete resource request failed", "delete resource")
	if err != nil {
		return err
	}
	resp.Body.Close()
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
	req, err := c.newRequest(ctx, http.MethodPost, c.baseEndpoint+path+"/adopt", nil, body, "application/json")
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
