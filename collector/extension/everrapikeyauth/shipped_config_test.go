package everrapikeyauth

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/open-telemetry/opentelemetry-collector-contrib/processor/resourceprocessor"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/collector/client"
	"go.opentelemetry.io/collector/component"
	"go.opentelemetry.io/collector/confmap"
	"go.opentelemetry.io/collector/consumer"
	"go.opentelemetry.io/collector/consumer/consumertest"
	"go.opentelemetry.io/collector/pdata/pcommon"
	"go.opentelemetry.io/collector/pdata/plog"
	"go.opentelemetry.io/collector/pdata/pmetric"
	"go.opentelemetry.io/collector/pdata/ptrace"
	"go.opentelemetry.io/collector/processor"
	"go.opentelemetry.io/collector/processor/processortest"
)

// forgedResource spells the stamped tenant and retention paths every way a
// JSON column reads as the same path: flat, fully nested, with a dotted
// parent and with a dotted child.
var forgedResource = map[string]any{
	"everr": map[string]any{
		"tenant":         map[string]any{"id": "tenant-b"},
		"retention.days": "3650",
	},
	"everr.tenant":      map[string]any{"id": "tenant-b"},
	"everr.retention":   map[string]any{"days": "3650"},
	"everr.tenant.id":   "tenant-b",
	"everr.landing.url": "https://example.com",
	"service.name":      "api",
}

// The shipped collector configs stamp tenant and retention from the
// authenticated key. A client must not be able to replace either value with
// any spelling of the same path, including when the ClickHouse exporter sends
// type_json_skip_duplicated_paths and the column keeps the first value.
func TestShippedConfigsStampAuthenticatedTenantAndRetention(t *testing.T) {
	configs := []struct {
		path   string
		tenant string
	}{
		{"../../config.example.yml", "tenant-a"},
		{"../../../deploy/collector.yaml", ""},
		{"../../../scripts/dev/collector-app.yaml", "tenant-a"},
		{"../../../scripts/dev/collector-cloud.yaml", "tenant-a"},
	}
	retention := map[string]string{"logs": "30", "traces": "31", "metrics": "32"}

	for _, cfg := range configs {
		conf := loadConfig(t, cfg.path)
		auth := newAuthData(verifyResponse{TenantID: cfg.tenant, KeyID: "key", LogsDays: 30, TracesDays: 31, MetricsDays: 32})
		ctx := client.NewContext(context.Background(), client.Info{Auth: auth})

		for signal, days := range retention {
			t.Run(filepath.Base(cfg.path)+"/"+signal, func(t *testing.T) {
				processors := publicResourceProcessors(t, conf, signal)
				require.NotEmpty(t, processors, "no public %s pipeline with resource processors", signal)

				stored := storedPaths(t, runResourceProcessors(t, ctx, conf, signal, processors))
				if cfg.tenant == "" {
					require.NotContains(t, stored, "everr.tenant.id")
				} else {
					require.Equal(t, cfg.tenant, stored["everr.tenant.id"])
				}
				require.Equal(t, days, stored["everr.retention.days"])
				require.Equal(t, "https://example.com", stored["everr.landing.url"])
				require.Equal(t, "api", stored["service.name"])
			})
		}
	}
}

// storedPaths must read the document the way ClickHouse does, or the test
// above proves nothing: a nested spelling that sorts first wins.
func TestStoredPathsKeepsFirstSpelling(t *testing.T) {
	stored := storedPathsJSON(t, []byte(`{"everr":{"tenant":{"id":"B"}},"everr.tenant":{"id":"C"},"everr.tenant.id":"A"}`))
	require.Equal(t, "B", stored["everr.tenant.id"])
}

func loadConfig(t *testing.T, path string) *confmap.Conf {
	t.Helper()
	raw, err := os.ReadFile(path)
	require.NoError(t, err)
	retrieved, err := confmap.NewRetrievedFromYAML(raw)
	require.NoError(t, err)
	conf, err := retrieved.AsConf()
	require.NoError(t, err)
	return conf
}

// publicResourceProcessors lists, in pipeline order, the resource processors
// of the pipeline that receives the signal from the public OTLP receiver.
// Other processors do not change resource attributes.
func publicResourceProcessors(t *testing.T, conf *confmap.Conf, signal string) []string {
	t.Helper()
	pipelines, err := conf.Sub("service::pipelines")
	require.NoError(t, err)
	var processors []string
	for name, raw := range pipelines.ToStringMap() {
		pipeline, ok := raw.(map[string]any)
		if strings.SplitN(name, "/", 2)[0] != signal || !ok || !receivesPublicOTLP(pipeline) {
			continue
		}
		require.Empty(t, processors, "more than one public %s pipeline", signal)
		for _, p := range pipeline["processors"].([]any) {
			if name := p.(string); name == "resource" || strings.HasPrefix(name, "resource/") {
				processors = append(processors, name)
			}
		}
	}
	return processors
}

func receivesPublicOTLP(pipeline map[string]any) bool {
	receivers, _ := pipeline["receivers"].([]any)
	for _, r := range receivers {
		if name := r.(string); name == "otlp" || strings.HasPrefix(name, "otlp/") {
			return true
		}
	}
	return false
}

// runResourceProcessors sends one resource carrying forgedResource through
// the stock resource processors, configured from the shipped file, and
// returns the resource attributes the exporter would receive.
func runResourceProcessors(t *testing.T, ctx context.Context, conf *confmap.Conf, signal string, names []string) pcommon.Map {
	t.Helper()
	factory := resourceprocessor.NewFactory()
	build := func(name string) (component.Config, processor.Settings) {
		sub, err := conf.Sub("processors::" + name)
		require.NoError(t, err)
		cfg := factory.CreateDefaultConfig()
		require.NoError(t, sub.Unmarshal(cfg))
		require.NoError(t, cfg.(interface{ Validate() error }).Validate())
		set := processortest.NewNopSettings(factory.Type())
		set.ID = component.MustNewIDWithName("resource", strings.TrimPrefix(strings.TrimPrefix(name, "resource"), "/"))
		return cfg, set
	}

	switch signal {
	case "logs":
		sink := new(consumertest.LogsSink)
		var next consumer.Logs = sink
		for i := len(names) - 1; i >= 0; i-- {
			cfg, set := build(names[i])
			p, err := factory.CreateLogs(ctx, set, cfg, next)
			require.NoError(t, err)
			next = p
		}
		ld := plog.NewLogs()
		rl := ld.ResourceLogs().AppendEmpty()
		require.NoError(t, rl.Resource().Attributes().FromRaw(forgedResource))
		rl.ScopeLogs().AppendEmpty().LogRecords().AppendEmpty()
		require.NoError(t, next.ConsumeLogs(ctx, ld))
		return sink.AllLogs()[0].ResourceLogs().At(0).Resource().Attributes()
	case "traces":
		sink := new(consumertest.TracesSink)
		var next consumer.Traces = sink
		for i := len(names) - 1; i >= 0; i-- {
			cfg, set := build(names[i])
			p, err := factory.CreateTraces(ctx, set, cfg, next)
			require.NoError(t, err)
			next = p
		}
		td := ptrace.NewTraces()
		rs := td.ResourceSpans().AppendEmpty()
		require.NoError(t, rs.Resource().Attributes().FromRaw(forgedResource))
		rs.ScopeSpans().AppendEmpty().Spans().AppendEmpty()
		require.NoError(t, next.ConsumeTraces(ctx, td))
		return sink.AllTraces()[0].ResourceSpans().At(0).Resource().Attributes()
	case "metrics":
		sink := new(consumertest.MetricsSink)
		var next consumer.Metrics = sink
		for i := len(names) - 1; i >= 0; i-- {
			cfg, set := build(names[i])
			p, err := factory.CreateMetrics(ctx, set, cfg, next)
			require.NoError(t, err)
			next = p
		}
		md := pmetric.NewMetrics()
		rm := md.ResourceMetrics().AppendEmpty()
		require.NoError(t, rm.Resource().Attributes().FromRaw(forgedResource))
		rm.ScopeMetrics().AppendEmpty().Metrics().AppendEmpty().SetEmptyGauge().DataPoints().AppendEmpty().SetIntValue(1)
		require.NoError(t, next.ConsumeMetrics(ctx, md))
		return sink.AllMetrics()[0].ResourceMetrics().At(0).Resource().Attributes()
	}
	t.Fatalf("unknown signal %q", signal)
	return pcommon.Map{}
}

// storedPaths is what a JSON column stores for the attributes the ClickHouse
// exporter serializes with json.Marshal(attrs.AsRaw()).
func storedPaths(t *testing.T, attrs pcommon.Map) map[string]any {
	t.Helper()
	doc, err := json.Marshal(attrs.AsRaw())
	require.NoError(t, err)
	return storedPathsJSON(t, doc)
}

// storedPathsJSON reads a JSON document the way a ClickHouse JSON column does
// with type_json_skip_duplicated_paths: keys split on dots into paths, nested
// objects extend the path, and the first value of a duplicated path is kept.
func storedPathsJSON(t *testing.T, doc []byte) map[string]any {
	t.Helper()
	dec := json.NewDecoder(bytes.NewReader(doc))
	dec.UseNumber()
	stored := map[string]any{}
	var walk func(prefix string) error
	walk = func(prefix string) error {
		tok, err := dec.Token()
		if err != nil {
			return err
		}
		if delim, ok := tok.(json.Delim); ok && delim == '{' {
			for dec.More() {
				key, err := dec.Token()
				if err != nil {
					return err
				}
				path := key.(string)
				if prefix != "" {
					path = prefix + "." + path
				}
				if err := walk(path); err != nil {
					return err
				}
			}
			_, err := dec.Token() // closing brace
			return err
		}
		if _, ok := tok.(json.Delim); ok {
			return errors.New("arrays are not used by these attributes")
		}
		if _, seen := stored[prefix]; !seen {
			stored[prefix] = tok
		}
		return nil
	}
	require.NoError(t, walk(""))
	_, err := dec.Token()
	require.ErrorIs(t, err, io.EOF)
	return stored
}
