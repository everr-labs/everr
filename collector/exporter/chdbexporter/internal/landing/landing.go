package landing

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"time"

	"github.com/everr-labs/everr/collector/internal/localgateway/chdb"
)

// A dotted column name such as Events.Name is a Nested sub-column.
type Table struct {
	Name    string
	Columns []string
}

var (
	Logs = Table{Name: "otel.otel_logs", Columns: []string{
		"Timestamp",
		"TraceId",
		"SpanId",
		"TraceFlags",
		"SeverityText",
		"SeverityNumber",
		"ServiceName",
		"Body",
		"ResourceSchemaUrl",
		"ResourceAttributes",
		"ScopeSchemaUrl",
		"ScopeName",
		"ScopeVersion",
		"ScopeAttributes",
		"LogAttributes",
		"ResourceAttributesKeys",
		"ScopeAttributesKeys",
		"LogAttributesKeys",
		"EventName",
	}}

	// Recordings is where the logs exporter writes when it receives only
	// browser recording Segments. No view copies the rows: the Segments land in
	// the table that queries read, as on a server installation.
	Recordings = Table{Name: "app.recordings", Columns: Logs.Columns}

	Traces = Table{Name: "otel.otel_traces", Columns: []string{
		"Timestamp",
		"TraceId",
		"SpanId",
		"ParentSpanId",
		"TraceState",
		"SpanName",
		"SpanKind",
		"ServiceName",
		"ResourceAttributes",
		"ScopeName",
		"ScopeVersion",
		"SpanAttributes",
		"Duration",
		"StatusCode",
		"StatusMessage",
		"Events.Timestamp",
		"Events.Name",
		"Events.Attributes",
		"Links.TraceId",
		"Links.SpanId",
		"Links.TraceState",
		"Links.Attributes",
		"ResourceAttributesKeys",
		"SpanAttributesKeys",
	}}

	MetricsGauge = Table{Name: "otel.otel_metrics_gauge", Columns: metricColumns(
		"Value",
		"Flags",
		"Exemplars.FilteredAttributes",
		"Exemplars.TimeUnix",
		"Exemplars.Value",
		"Exemplars.SpanId",
		"Exemplars.TraceId",
	)}

	MetricsSum = Table{Name: "otel.otel_metrics_sum", Columns: metricColumns(
		"Value",
		"Flags",
		"Exemplars.FilteredAttributes",
		"Exemplars.TimeUnix",
		"Exemplars.Value",
		"Exemplars.SpanId",
		"Exemplars.TraceId",
		"AggregationTemporality",
		"IsMonotonic",
	)}

	MetricsHistogram = Table{Name: "otel.otel_metrics_histogram", Columns: metricColumns(
		"Count",
		"Sum",
		"BucketCounts",
		"ExplicitBounds",
		"Exemplars.FilteredAttributes",
		"Exemplars.TimeUnix",
		"Exemplars.Value",
		"Exemplars.SpanId",
		"Exemplars.TraceId",
		"Flags",
		"Min",
		"Max",
		"AggregationTemporality",
	)}

	MetricsExponentialHistogram = Table{Name: "otel.otel_metrics_exponential_histogram", Columns: metricColumns(
		"Count",
		"Sum",
		"Scale",
		"ZeroCount",
		"PositiveOffset",
		"PositiveBucketCounts",
		"NegativeOffset",
		"NegativeBucketCounts",
		"Exemplars.FilteredAttributes",
		"Exemplars.TimeUnix",
		"Exemplars.Value",
		"Exemplars.SpanId",
		"Exemplars.TraceId",
		"Flags",
		"Min",
		"Max",
		"AggregationTemporality",
	)}

	MetricsSummary = Table{Name: "otel.otel_metrics_summary", Columns: metricColumns(
		"Count",
		"Sum",
		"ValueAtQuantiles.Quantile",
		"ValueAtQuantiles.Value",
		"Flags",
	)}

	// Upstream clickhouseexporter's profiles insert, in its column order.
	Profiles = Table{Name: "otel.otel_profiles", Columns: []string{
		"Timestamp",
		"ProfileId",
		"SampleType",
		"SampleUnit",
		"ServiceName",
		"ResourceAttributes",
		"ScopeName",
		"ScopeVersion",
		"ProfileAttributes",
		"SampleAttributes",
		"StackHash",
		"Addresses",
		"FunctionNames",
		"FileNames",
		"LineNumbers",
		"MappingFileNames",
		"Values",
		"TimestampsUnixNano",
		"DurationNano",
		"Period",
		"PeriodType",
		"PeriodUnit",
		"TraceId",
		"SpanId",
	}}
)

func Tables() []Table {
	return []Table{Logs, Recordings, Traces, MetricsGauge, MetricsSum, MetricsHistogram, MetricsExponentialHistogram, MetricsSummary, Profiles}
}

func metricColumns(kind ...string) []string {
	return append([]string{
		"ResourceAttributes",
		"ResourceSchemaUrl",
		"ScopeName",
		"ScopeVersion",
		"ScopeAttributes",
		"ScopeDroppedAttrCount",
		"ScopeSchemaUrl",
		"ServiceName",
		"MetricName",
		"MetricDescription",
		"MetricUnit",
		"Attributes",
		"StartTimeUnix",
		"TimeUnix",
	}, kind...)
}

type Batch struct {
	table Table
	rows  bytes.Buffer
}

func NewBatch(table Table) *Batch {
	return &Batch{table: table}
}

// Append adds one row. The values are in the order of the table's columns,
// and the Go type of a value decides how it is written, not the column:
//
//   - time.Time is an RFC 3339 string in UTC with nanoseconds, which parses
//     into DateTime and DateTime64 at the precision each column has. A bare
//     number would be read as the column's own ticks.
//   - json.RawMessage is written as it is. A JSON column needs one: a string
//     would be stored as text.
//   - A float64 that is NaN or infinite, alone or in a []float64, is the
//     quoted "nan", "inf" or "-inf" that Float64 columns read. encoding/json
//     refuses those values.
//   - Anything else goes through encoding/json. A nil slice is written as
//     null, which ClickHouse reads as an empty array.
func (b *Batch) Append(values ...any) error {
	if len(values) != len(b.table.Columns) {
		return fmt.Errorf("%s: %d values for %d columns", b.table.Name, len(values), len(b.table.Columns))
	}
	start := b.rows.Len()
	for i, value := range values {
		encoded, err := encode(value)
		if err != nil {
			b.rows.Truncate(start)
			return fmt.Errorf("%s: column %s: %w", b.table.Name, b.table.Columns[i], err)
		}
		if i == 0 {
			b.rows.WriteByte('{')
		} else {
			b.rows.WriteByte(',')
		}
		b.rows.WriteByte('"')
		b.rows.WriteString(b.table.Columns[i])
		b.rows.WriteString(`":`)
		b.rows.Write(encoded)
	}
	b.rows.WriteString("}\n")
	return nil
}

func encode(value any) ([]byte, error) {
	switch value := value.(type) {
	case time.Time:
		return json.Marshal(value.UTC().Format(time.RFC3339Nano))
	case json.RawMessage:
		return value, nil
	case float64:
		return json.Marshal(jsonFloat(value))
	case []float64:
		if slices.ContainsFunc(value, nonFinite) {
			floats := make([]any, len(value))
			for i, v := range value {
				floats[i] = jsonFloat(v)
			}
			return json.Marshal(floats)
		}
	}
	return json.Marshal(value)
}

func nonFinite(v float64) bool {
	return math.IsNaN(v) || math.IsInf(v, 0)
}

func jsonFloat(v float64) any {
	switch {
	case math.IsNaN(v):
		return "nan"
	case math.IsInf(v, 1):
		return "inf"
	case math.IsInf(v, -1):
		return "-inf"
	}
	return v
}

// Send writes the rows in one INSERT. A batch without rows sends nothing.
//
// Attributes may spell one path twice, as http.method next to
// http: {method: ...}. A JSON column fails the whole insert on that unless
// type_json_skip_duplicated_paths keeps the first value.
//
// The session keeps Cloud's older setting defaults, so the insert names the
// parsing it needs: timestamps are RFC 3339 strings, which only best_effort
// reads, and values must parse exactly, as Cloud's native-protocol writes
// store them.
func (b *Batch) Send(ctx context.Context, handle *chdb.Handle) error {
	if b.rows.Len() == 0 {
		return nil
	}
	statement := "INSERT INTO " + b.table.Name + " SETTINGS type_json_skip_duplicated_paths = 1, date_time_input_format = 'best_effort', precise_float_parsing = 1 FORMAT JSONEachRow\n" + b.rows.String()
	return handle.Do(ctx, func(_ context.Context, session chdb.Session) error {
		result, err := session.Query(statement, "")
		if result != nil {
			result.Free()
		}
		return err
	})
}
