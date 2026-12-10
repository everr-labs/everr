# PHP Instrumentation

Use this rule for PHP apps served by PHP-FPM. Its [Extensions and packages](#extensions-and-packages) and [Environment](#environment) sections apply to every PHP app, framework or not. The rest is for apps without a framework rule: once runtime metrics arrive, continue with [Symfony](symfony.md) or [Laravel on PHP-FPM](laravel-php.md) for framework apps. Use only the official OpenTelemetry PHP projects (the `opentelemetry` extension, the SDK, the `opentelemetry-auto-*` instrumentations, and `opentelemetry-logger-monolog`) and fill their gaps with small app-owned classes. Don't add third-party OpenTelemetry bundles or agents.

## Contents

- Setup: [Extensions and packages](#extensions-and-packages), [Environment](#environment)
- Signals: [Database](#database), [Logs and errors](#logs-and-errors), [Request spans](#request-spans)
- Checks: [Validation](#validation), [Pitfalls](#pitfalls)

## Extensions And Packages

- `ext-opentelemetry` is required: the auto-instrumentation packages hook through it. Install `ext-protobuf` too; plain-PHP protobuf encoding runs on every request.
- Docker on the official image: `pecl install opentelemetry protobuf && docker-php-ext-enable opentelemetry protobuf`. On Alpine variants, wrap it in `apk add --no-cache --virtual .build-deps $PHPIZE_DEPS` and `apk del .build-deps`. Follow the image's existing style if it already uses another installer, such as mlocati's `install-php-extensions`. Elsewhere: `pecl install`, then enable both in `php.ini`. PIE installs `open-telemetry/ext-opentelemetry` but not the protobuf extension.
- PHP 8.1: use `pecl install opentelemetry protobuf-4.33.6` and enable the module as `protobuf`. Protobuf 5 requires PHP 8.2.
- Check with `php --ri opentelemetry` in the same image or SAPI that serves the app.

```sh
composer config allow-plugins.tbachert/spi true
composer require open-telemetry/sdk open-telemetry/exporter-otlp \
  open-telemetry/opentelemetry-metrics-runtime \
  guzzlehttp/guzzle
```

- `opentelemetry-metrics-runtime` emits `php.memory.*`, `php.gc.*`, `php.opcache.*`, and `process.cpu.time` per PHP process, which feed Everr's built-in PHP Runtime dashboard. It registers through the `tbachert/spi` Composer plugin: the plugin precomputes the registration list at install time. Use one registration path.
- The OTLP/HTTP exporter needs PSR-18 and PSR-17 implementations. Without them the SDK logs `No PSR-17 url factory found` and exports nothing. Guzzle provides both; reuse existing implementations if the app has them.
- Install the Monolog bridge only for plain PHP and Symfony logging. Laravel provides its own log watcher.

## Environment

The SDK autoloader decides whether to initialize while Composer's autoloader runs, before any app code. A `.env` file the app or framework loads itself, even with `putenv()`, comes too late. Set variables in the environment that starts the process and pass them through the FPM pool (`env[...]`, which works with `clear_env = yes`). CLI scripts and workers need the same variables.

```ini
env[OTEL_PHP_AUTOLOAD_ENABLED] = true
env[OTEL_SERVICE_NAME] = <service>
env[OTEL_RESOURCE_ATTRIBUTES] = $OTEL_RESOURCE_ATTRIBUTES
env[OTEL_EXPORTER_OTLP_ENDPOINT] = $OTEL_EXPORTER_OTLP_ENDPOINT
env[OTEL_EXPORTER_OTLP_HEADERS] = $OTEL_EXPORTER_OTLP_HEADERS
env[OTEL_EXPORTER_OTLP_PROTOCOL] = http/protobuf
env[OTEL_TRACES_EXPORTER] = otlp
env[OTEL_LOGS_EXPORTER] = otlp
env[OTEL_METRICS_EXPORTER] = otlp
env[OTEL_PROPAGATORS] = tracecontext,baggage
env[OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE] = lowmemory
```

- Base endpoint only; the exporters append `/v1/<signal>`. From a container to the local collector, use `host.docker.internal` with the port from `everr local status`.
- Use `lowmemory` temporality: delta for synchronous counters and histograms, cumulative for observable instruments. Every FPM request starts a fresh meter provider, and a worker that flushes repeatedly would otherwise send overlapping cumulative points, so app counters must be delta. The runtime metrics are observable counters over the whole process: with `delta` each request resends the process total as a delta, and sums overcount (measured: 3.3 s of reported CPU for about 0.56 s used). With `lowmemory` they stay cumulative per `process.pid`, which the PHP Runtime dashboard expects.
- Give each long-running worker its own `service.instance.id`. FPM doesn't need one.
- Tests: `OTEL_SDK_DISABLED=true` in the environment the test process starts in. PHPUnit applies `phpunit.xml` `<env>` values after Composer's autoloader has run, which is too late. Per instrumentation: `OTEL_PHP_DISABLED_INSTRUMENTATIONS=<name>`, such as `pdo`.
- The default batch processors export at shutdown, after the script. The client waits for that export unless the response is finished first with `fastcgi_finish_request()`. Don't switch to simple processors: they export before the response.
- Set `service.version` in `OTEL_RESOURCE_ATTRIBUTES`; it is not detected.

### Verify the runtime before framework setup

Restart FPM, hit a dynamic route through the web server and query the selected destination:

```sql
SELECT max(TimeUnix) AS last_seen, count() AS samples FROM metrics_sum
WHERE ServiceName = '<service>' AND MetricName = 'php.memory.peak_usage'
  AND TimeUnix >= now() - INTERVAL 15 MINUTE HAVING samples > 0
```

On PHP 8.1 with SDK 1.15, OTLP exporter 1.4, and runtime metrics 0.3, the runtime instrumentation may resolve the meter provider before Composer registers the exporter. For this combination, add `metrics-runtime` to `OTEL_PHP_DISABLED_INSTRUMENTATIONS` in the pool and CLI before process start. Register `RuntimeMetrics::register(Globals::meterProvider())` once from a root Composer `autoload.files` entry (runs after vendor registration), only when SDK autoload is enabled and the SDK is active. Run `composer dump-autoload`, restart, and repeat the query. Remove the manual registration and exclusion together after moving to the newer exporter.

## Database

- PDO: `composer require open-telemetry/opentelemetry-auto-pdo`. Spans are named after the method (`PDO::prepare`, `PDOStatement::execute`) and carry `db.system.name`, `db.namespace`, `server.address`, and `db.query.text` on `prepare`, `query`, and `exec`.
- Other clients have their own packages in `opentelemetry-php-contrib` (`auto-mysqli`, `auto-doctrine`, `auto-postgresql`, `auto-mongodb`). Install one per database layer: Doctrine and PDO together record every query twice, nested.

## Logs And Errors

For plain PHP, install `open-telemetry/opentelemetry-logger-monolog`. The snippets use Monolog 3.

Everr's Errors come from logs with severity `ERROR` or higher and `exception.*` attributes; span exception events don't create Errors. Without a framework, PHP writes uncaught exceptions and fatal errors only to its own error log, so register Monolog's `ErrorHandler` on a logger that has the OTLP handler:

```php
<?php

namespace App\Telemetry;

use Monolog\ErrorHandler;
use Monolog\Level;
use Monolog\Logger;
use Monolog\LogRecord;
use OpenTelemetry\API\Globals;
use OpenTelemetry\Contrib\Logs\Monolog\Handler;
use OpenTelemetry\Contrib\Logs\Monolog\HandlerConfiguration;

final class Logs
{
    private static ?Logger $logger = null;

    public static function logger(): Logger
    {
        if (self::$logger === null) {
            self::$logger = new Logger('app', [
                new Handler(Globals::loggerProvider(), Level::Info, config: new HandlerConfiguration(Handler::MODE_OTEL)),
            ], [self::fatalErrorAsException(...)]);
            ErrorHandler::register(self::$logger);
        }

        return self::$logger;
    }

    // Before PHP 8.5, a fatal error such as running out of memory is logged without an exception.
    private static function fatalErrorAsException(LogRecord $record): LogRecord
    {
        $c = $record->context;
        if (!isset($c['exception']) && isset($c['code'], $c['message'], $c['file'], $c['line']) && $record->level->isHigherThan(Level::Error)) {
            return $record->with(context: [
                'exception' => new \ErrorException($c['message'], 0, $c['code'], $c['file'], $c['line']),
                'code.file.path' => $c['file'],
                'code.line.number' => $c['line'],
            ]);
        }

        return $record;
    }
}
```

- The handler doesn't read `OTEL_PHP_MONOLOG_ATTRIB_MODE` when constructed in code; pass `HandlerConfiguration(Handler::MODE_OTEL)`. Mode `otel` writes context keys as attributes and maps `context['exception']` to `exception.type`, `exception.message`, and `exception.stacktrace`. Mode `psr3` prefixes them with `context.`.
- If the app already builds a Monolog logger, add the handler and processor to it and keep its other handlers. Register `ErrorHandler` once.
- Uncaught exceptions (including `Error`s such as an undefined function) are logged at `ERROR` and the response becomes a 500. Monolog sets the 500 only when `display_errors` is off: with it on, the response stays 200 and the request span isn't marked as failed.
- Fatal errors (out of memory, time limit) are logged at `ALERT` from a shutdown function. Before PHP 8.5 their context has no exception, so without the processor they aren't Errors. The stack trace of the made-up `ErrorException` points at the processor; the location is in `code.file.path` and `code.line.number`. Errors are grouped by type and message, so this doesn't split groups.
- Warnings and notices are logged at their own level and are not Errors. `@`-silenced calls aren't logged.
- Caught failures: log them with the exception in context and an operation-oriented message, `Logs::logger()->error('order.charge.failed', ['exception' => $e])`.
- Frameworks with their own error handler (Symfony, Laravel) already log uncaught exceptions. Don't register Monolog's `ErrorHandler` there, or a failure can be logged twice.

## Request Spans

Without a framework instrumentation, nothing creates the server span. Start it in the front controller and end it in a shutdown function:

```php
<?php

namespace App\Telemetry;

use OpenTelemetry\API\Globals;
use OpenTelemetry\API\Trace\SpanInterface;
use OpenTelemetry\API\Trace\SpanKind;
use OpenTelemetry\API\Trace\StatusCode;

final class RequestSpan
{
    private static ?SpanInterface $span = null;

    public static function start(): void
    {
        $method = $_SERVER['REQUEST_METHOD'];
        $span = Globals::tracerProvider()->getTracer('app')
            ->spanBuilder($method)
            ->setSpanKind(SpanKind::KIND_SERVER)
            ->setParent(Globals::propagator()->extract(getallheaders()))
            ->setAttribute('http.request.method', $method)
            ->setAttribute('url.path', parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH))
            ->startSpan();
        $scope = $span->activate();
        self::$span = $span;

        register_shutdown_function(static function () use ($span, $scope): void {
            $status = http_response_code();
            $span->setAttribute('http.response.status_code', $status);
            if ($status >= 500) {
                $span->setStatus(StatusCode::STATUS_ERROR);
            }
            $scope->detach();
            $span->end();
        });
    }

    // Call it once the router has matched, with the route's template.
    public static function route(string $template): void
    {
        self::$span?->updateName($_SERVER['REQUEST_METHOD'].' '.$template)
            ->setAttribute('http.route', $template);
    }
}
```

```php
// public/index.php
require __DIR__.'/../vendor/autoload.php';

App\Telemetry\Logs::logger();   // first: its fatal-error shutdown function must run while the span is open
App\Telemetry\RequestSpan::start();

// router: RequestSpan::route('/orders/{id}') on match

fastcgi_finish_request();
```

- Order matters. Shutdown functions run in registration order: if `RequestSpan::start()` runs first, its shutdown function detaches the scope before Monolog logs a fatal error, and that Error arrives with an empty `TraceId`.
- The SDK registers its own flush as a nested shutdown function, so it runs after the span ends; the span is exported.
- `RequestSpan::route()` takes the route **template** from the app's router, never the URL. Unmatched requests keep the span name `GET` and no `http.route`.
- The app's front controller may be a framework's or a legacy router. Find where the route is resolved and call `route()` there. If the app has several entry scripts, start the span in each, or in a shared bootstrap file.
- If the framework has an `opentelemetry-auto-<framework>` package (Laravel, Slim, Yii, CakePHP, CodeIgniter, WordPress, Magento 2, Phalcon), use it instead of `RequestSpan`, then check that its span names and `http.route` are route templates.

## Validation

Follow `validation.md`. PHP-specific checks, with `<service>` replaced:

- Requests: spans are named `<METHOD> <path template>` with `http.route`; an uncaught exception gives status `Error` and `http.response.status_code` 500; a missing route is `GET` with no `http.route`; a request with a `traceparent` header joins that trace.

```sql
SELECT SpanName, StatusCode, toString(SpanAttributes.`http.route`) AS route, SpanAttributes.http.response.status_code AS status
FROM traces
WHERE Timestamp > now() - INTERVAL 10 MINUTE AND ServiceName = '<service>' AND SpanKind = 'Server'
ORDER BY Timestamp DESC
LIMIT 20
```

- Errors: trigger an uncaught exception, a call to an undefined function, an out-of-memory fatal (in a throwaway route with a low `memory_limit`), a warning, and a 404. Expect exactly one Error row for each of the first three, each with `TraceId` and `exception.type`, and none for the warning or the 404.

```sql
SELECT count() AS errors FROM logs
WHERE Timestamp > now() - INTERVAL 15 MINUTE AND ServiceName = '<service>' AND TraceId = '<test-trace-id>'
  AND SeverityNumber >= 17 AND notEmpty(toString(LogAttributes.`exception.type`))
```

- Database: query spans are children of the request span, with placeholders in `db.query.text`.
- Runtime: `php.memory.usage` and `process.cpu.time` are in `metrics_sum` with `AggregationTemporality` 2.

## Pitfalls

- Metric **names** must not start with `everr.`: Everr's public ingest drops them as reserved, though the local collector accepts them. Use the app or framework namespace. Custom **attributes** still take the `everr.` prefix.
- Prepared statements keep placeholders in `db.query.text`, but SQL with values written into it is recorded verbatim. Point out such queries and bind them.
- Install the extensions wherever the app's PHP runs: the FPM image, and the images or hosts that run workers and cron.
- OPcache revalidates files every 2 seconds by default: after editing a file in a running container, wait or restart FPM before checking the result.
- Runtime metrics arriving with `AggregationTemporality` 1 (delta) mean the temporality preference is `delta`, not `lowmemory`.
- Everr can't profile PHP yet. Don't add a profiler.
