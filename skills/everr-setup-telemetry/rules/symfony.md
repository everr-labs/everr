# Symfony Instrumentation

Use this rule for Symfony apps served by PHP-FPM, plus their console commands and Messenger workers. Apply the [Extensions and packages](php.md#extensions-and-packages) and [Environment](php.md#environment) sections of `php.md` first; this rule replaces the rest of `php.md` (its `Logs` class, `ErrorHandler`, and `RequestSpan`), because Symfony logs failures itself and `opentelemetry-auto-symfony` creates the request spans. It uses only the official OpenTelemetry PHP projects (adding `opentelemetry-auto-symfony` and `opentelemetry-auto-doctrine` or `opentelemetry-auto-pdo`) and fills their gaps with small app-owned classes. Don't add third-party Symfony OpenTelemetry bundles.

## Contents

- Setup: [Packages](#packages), [Environment](#environment)
- Signals: [Logs](#logs), [Errors](#errors), [Route templates](#route-templates), [Messenger traces](#messenger-traces), [Messenger metrics](#messenger-metrics), [Queue size](#queue-size)
- Checks: [Validation](#validation), [Pitfalls](#pitfalls)

Put the app-owned classes under `src/Telemetry/` with attribute-based autoconfiguration (`#[AsEventListener]`, `#[AsMonologProcessor]`, `#[AsCommand]`). Exclude `TraceStamp.php` from service registration if the app's `services.yaml` resource would pick it up and fail to autowire it.

## Packages

On top of the packages in `php.md`:

```sh
composer require open-telemetry/opentelemetry-auto-symfony
```

- Start with a request. Add database instrumentation for the database layer in use. Doctrine apps: `opentelemetry-auto-doctrine` (adds `db.operation.name`). PDO without Doctrine: `opentelemetry-auto-pdo`. Never both: every query is recorded twice, nested.
- Logs and errors: install `open-telemetry/opentelemetry-logger-monolog` and `symfony/monolog-bundle`. The processor below uses Monolog 3. Add Messenger listeners only for the requested queue signals. Symfony 6.4 needs explicit event attributes on handlers with union parameters.

## Environment

Use the pool variables from `php.md`. Symfony-specific:

- Symfony `.env` files, even with `usePutenv()`, load after Composer's autoloader, so the SDK never sees them. Console commands and Messenger workers need the variables in their own process environment.
- Symfony's `Response::send()` calls `fastcgi_finish_request()` under FPM, so the client doesn't wait for the export, but the FPM child does.
- `OTEL_PHP_DISABLED_INSTRUMENTATIONS` names: `symfony`, `doctrine`, `pdo`.

## Logs

Register the official handler with the global logger provider. The handler doesn't read `OTEL_PHP_MONOLOG_ATTRIB_MODE` when built by the container, so bind a `HandlerConfiguration`:

```yaml
# config/services.yaml
services:
  OpenTelemetry\API\Logs\LoggerProviderInterface:
    factory: ['OpenTelemetry\API\Globals', "loggerProvider"]
  OpenTelemetry\Contrib\Logs\Monolog\HandlerConfiguration:
    arguments:
      $mode: otel
  OpenTelemetry\Contrib\Logs\Monolog\Handler:
    arguments:
      $loggerProvider: '@OpenTelemetry\API\Logs\LoggerProviderInterface'
      $level: !php/const Monolog\Level::Info
      $config: '@OpenTelemetry\Contrib\Logs\Monolog\HandlerConfiguration'
```

```yaml
# config/packages/monolog.yaml (add to each environment that exports)
monolog:
  handlers:
    otel:
      type: service
      id: OpenTelemetry\Contrib\Logs\Monolog\Handler
      channels: ["!messenger"] # only with MessengerFailureTelemetry below
```

- Mode `otel` writes context keys as attributes and maps `context['exception']` to `exception.type`, `exception.message`, and `exception.stacktrace`. Mode `psr3` prefixes them with `context.`.
- Records carry the trace and span active when they're written.
- Keep the app's existing local handlers; the OTLP handler is added next to them.

## Errors

Everr's Errors come from logs with severity `ERROR` or higher and `exception.*` attributes; span exception events don't create Errors. Symfony already logs each failure with its exception, so the handler above captures them. What the app adds:

1. **4xx responses**: Symfony logs `HttpException`s below 500 at `ERROR`, so every 404 becomes an Error. Lower them for the OTLP handler only:

```php
<?php

namespace App\Telemetry;

use Monolog\Attribute\AsMonologProcessor;
use Monolog\Level;
use Monolog\LogRecord;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;

#[AsMonologProcessor(handler: 'otel')]
final class ClientErrorLevel
{
    public function __invoke(LogRecord $record): LogRecord
    {
        $error = $record->context['exception'] ?? null;
        if ($record->channel === 'request' && $error instanceof HttpExceptionInterface && $error->getStatusCode() < 500) {
            return $record->with(level: Level::Notice);
        }

        return $record;
    }
}
```

2. **Console commands** have no span, so their error logs have no trace. Add one span per command. Skip `messenger:consume`, which runs for the worker's lifetime:

```php
<?php

namespace App\Telemetry;

use OpenTelemetry\API\Globals;
use OpenTelemetry\API\Trace\SpanInterface;
use OpenTelemetry\API\Trace\StatusCode;
use OpenTelemetry\Context\ScopeInterface;
use Symfony\Component\Console\Event\ConsoleCommandEvent;
use Symfony\Component\Console\Event\ConsoleErrorEvent;
use Symfony\Component\Console\Event\ConsoleTerminateEvent;
use Symfony\Component\EventDispatcher\Attribute\AsEventListener;

final class ConsoleTelemetry
{
    private ?ScopeInterface $scope = null;
    private ?SpanInterface $span = null;

    #[AsEventListener(priority: 1024)]
    public function start(ConsoleCommandEvent $event): void
    {
        $command = $event->getCommand()?->getName();
        if ($command !== null && $command !== 'messenger:consume') {
            $this->span = Globals::tracerProvider()->getTracer('app.console')->spanBuilder($command)->startSpan();
            $this->scope = $this->span->activate();
        }
    }

    #[AsEventListener(priority: 1024)]
    public function error(ConsoleErrorEvent $event): void
    {
        $this->span?->recordException($event->getError())->setStatus(StatusCode::STATUS_ERROR);
    }

    #[AsEventListener(priority: -1024)]
    public function finish(ConsoleTerminateEvent $event): void
    {
        $this->span?->end();
        $this->scope?->detach();
        $this->scope = null;
        $this->span = null;
    }
}
```

3. **Messenger final failures**: Symfony logs retries at `WARNING` (not Errors) and the final failure at `CRITICAL` on the `messenger` channel. With [Messenger traces](#messenger-traces) in place that record is in the job's trace but on the dispatch span. To link it to the consumer span that failed, add this middleware to each bus (`framework.messenger.buses.<bus>.middleware: [App\Telemetry\MessengerFailureTelemetry]`) and exclude the `messenger` channel from the OTLP handler, so the final failure is logged once:

```php
<?php

namespace App\Telemetry;

use OpenTelemetry\Context\Context;
use OpenTelemetry\Context\ContextInterface;
use Psr\Log\LoggerInterface;
use Symfony\Component\EventDispatcher\Attribute\AsEventListener;
use Symfony\Component\Messenger\Envelope;
use Symfony\Component\Messenger\Event\WorkerMessageFailedEvent;
use Symfony\Component\Messenger\Middleware\MiddlewareInterface;
use Symfony\Component\Messenger\Middleware\StackInterface;
use Symfony\Component\Messenger\Stamp\ReceivedStamp;

final class MessengerFailureTelemetry implements MiddlewareInterface
{
    private ?ContextInterface $failureContext = null;

    public function __construct(private LoggerInterface $logger) {}

    public function handle(Envelope $envelope, StackInterface $stack): Envelope
    {
        try {
            return $stack->next()->handle($envelope, $stack);
        } catch (\Throwable $error) {
            if ($envelope->last(ReceivedStamp::class)) {
                $this->failureContext = Context::getCurrent();
            }
            throw $error;
        }
    }

    // Runs after Symfony has decided whether to retry.
    #[AsEventListener(priority: -50)]
    public function failed(WorkerMessageFailedEvent $event): void
    {
        $scope = $this->failureContext?->activate();
        $this->failureContext = null;
        try {
            if (!$event->willRetry()) {
                $this->logger->error('messenger.message.failed', ['exception' => $event->getThrowable()]);
            }
        } finally {
            $scope?->detach();
        }
    }
}
```

4. **Caught failures**: log them with the exception in context and an operation-oriented message, `$logger->error('order.charge.failed', ['exception' => $e])`. When the caught operation should show as a failed span, wrap it in a child span and set `STATUS_ERROR` on that span, not the request span.

Known upstream behavior: `opentelemetry-auto-symfony` creates two `CONSUME` spans per delivery (the routable bus and the inner bus) and marks both as `Error` for each failed attempt. That creates no extra Errors; don't try to filter it. [opentelemetry-php-contrib#768](https://github.com/open-telemetry/opentelemetry-php-contrib/pull/768) proposes a single span; check whether the installed version includes it before describing the trace shape.

## Route Templates

`opentelemetry-auto-symfony` sets `http.route` and the span name from `_route`, the route **name** (`GET app_order_show`), in a post-hook of `HttpKernel::terminate`. A listener that changes the span earlier is overwritten. Replace `_route` with the path template in the last terminate listener, and send the template as `x-everr-route` for `@everr/otel-web`:

```php
<?php

namespace App\Telemetry;

use Symfony\Component\DependencyInjection\Attribute\Autowire;
use Symfony\Component\EventDispatcher\Attribute\AsEventListener;
use Symfony\Component\HttpKernel\Event\ResponseEvent;
use Symfony\Component\HttpKernel\Event\TerminateEvent;
use Symfony\Component\Routing\Route;
use Symfony\Component\Routing\RouterInterface;
use Symfony\Contracts\Cache\CacheInterface;

final class RouteTemplate
{
    public function __construct(
        private readonly RouterInterface $router,
        #[Autowire(service: 'cache.system')] private readonly CacheInterface $cache,
    ) {}

    #[AsEventListener]
    public function onResponse(ResponseEvent $event): void
    {
        $name = $event->getRequest()->attributes->get('_route');
        if (!$event->isMainRequest() || !is_string($name)) {
            return;
        }
        // Loading the route collection is slow, so keep a name => path map until the next cache:clear.
        $paths = $this->cache->get('app.route_paths', fn () => array_map(
            fn (Route $route) => $route->getPath(),
            $this->router->getRouteCollection()->all(),
        ));
        if (isset($paths[$name])) {
            $event->getResponse()->headers->set('x-everr-route', $paths[$name]);
        }
    }

    // Runs after the other listeners, right before the instrumentation names the span from `_route`.
    #[AsEventListener(priority: -4096)]
    public function onTerminate(TerminateEvent $event): void
    {
        if ($path = $event->getResponse()->headers->get('x-everr-route')) {
            $event->getRequest()->attributes->set('_route', $path);
        }
    }
}
```

- `getRouteCollection()` reloads every route definition on each FPM request; keep the `cache.system` map.
- Check that no app terminate listener with a priority below `-4096` reads `_route` as a name. If one does, run this listener after it.
- Unmatched requests keep the span name `GET`, no `http.route`, and no header.
- This depends on where the upstream hook reads `_route`. After upgrading `opentelemetry-auto-symfony`, re-run the route validation.
- Upstream history: route templates shipped in [opentelemetry-php-contrib#495](https://github.com/open-telemetry/opentelemetry-php-contrib/pull/495) and were reverted in [#754](https://github.com/open-telemetry/opentelemetry-php-contrib/pull/754) because `getRouteCollection()` cost about 18 ms per request ([opentelemetry-php#2083](https://github.com/open-telemetry/opentelemetry-php/issues/2083)). [#755](https://github.com/open-telemetry/opentelemetry-php-contrib/pull/755) adds an opt-in route-path cache (`OTEL_PHP_SYMFONY_ROUTE_PATH_CACHE=true`). If the installed version supports that variable, set it and drop `onTerminate`; keep `onResponse` for the header.

## Messenger Traces

`opentelemetry-auto-symfony` creates `DISPATCH`, `SEND`, and `CONSUME` spans (attributes `symfony.messenger.*`) but doesn't propagate context: each consumed message starts a new trace. Carry W3C trace context in a stamp:

```php
<?php

namespace App\Telemetry;

use Symfony\Component\Messenger\Stamp\StampInterface;

final class TraceStamp implements StampInterface
{
    public function __construct(public readonly array $headers) {}
}
```

```php
<?php

namespace App\Telemetry;

use OpenTelemetry\API\Trace\Propagation\TraceContextPropagator;
use OpenTelemetry\Context\Context;
use OpenTelemetry\Context\ScopeInterface;
use Symfony\Component\EventDispatcher\Attribute\AsEventListener;
use Symfony\Component\Messenger\Event\SendMessageToTransportsEvent;
use Symfony\Component\Messenger\Event\WorkerMessageFailedEvent;
use Symfony\Component\Messenger\Event\WorkerMessageHandledEvent;
use Symfony\Component\Messenger\Event\WorkerMessageReceivedEvent;

final class MessengerTraceContext
{
    private ?ScopeInterface $scope = null;

    #[AsEventListener]
    public function onSend(SendMessageToTransportsEvent $event): void
    {
        // A retried message keeps the stamp, and so the trace, of its first dispatch.
        if ($event->getEnvelope()->last(TraceStamp::class)) {
            return;
        }
        $headers = [];
        TraceContextPropagator::getInstance()->inject($headers);
        $event->setEnvelope($event->getEnvelope()->with(new TraceStamp($headers)));
    }

    #[AsEventListener(priority: -4096)]
    public function onReceive(WorkerMessageReceivedEvent $event): void
    {
        $stamp = $event->getEnvelope()->last(TraceStamp::class);
        if ($event->shouldHandle() && $stamp) {
            $this->scope = TraceContextPropagator::getInstance()
                ->extract($stamp->headers, null, Context::getRoot())
                ->activate();
        }
    }

    #[AsEventListener(event: WorkerMessageHandledEvent::class, priority: -4096)]
    #[AsEventListener(event: WorkerMessageFailedEvent::class, priority: -4096)]
    public function onFinish(WorkerMessageHandledEvent|WorkerMessageFailedEvent $event): void
    {
        $this->scope?->detach();
        $this->scope = null;
    }
}
```

`WorkerMessageReceivedEvent` fires before the bus dispatch hooks open the `CONSUME` spans, and the handled/failed events fire after they close, so the consumer spans become children of `DISPATCH`. The stamp must survive the transport's serializer; it does with the default PHP serializer. With a custom serializer, check that stamps are kept.

## Messenger Metrics

Record semconv messaging metrics from worker events, and flush from `WorkerRunningEvent`: PHP has no background export thread, so a running worker otherwise exports only when it stops.

```php
<?php

namespace App\Telemetry;

use OpenTelemetry\API\Globals;
use OpenTelemetry\API\Metrics\MeterInterface;
use Symfony\Component\EventDispatcher\Attribute\AsEventListener;
use Symfony\Component\Messenger\Event\AbstractWorkerMessageEvent;
use Symfony\Component\Messenger\Event\WorkerMessageFailedEvent;
use Symfony\Component\Messenger\Event\WorkerMessageHandledEvent;
use Symfony\Component\Messenger\Event\WorkerMessageReceivedEvent;
use Symfony\Component\Messenger\Event\WorkerMessageRetriedEvent;
use Symfony\Component\Messenger\Event\WorkerRunningEvent;
use Symfony\Component\Messenger\Exception\HandlerFailedException;

final class MessengerMetrics
{
    private int $startedAt = 0;
    private int $flushAt = 0;

    #[AsEventListener(priority: -4095)]
    public function onReceive(WorkerMessageReceivedEvent $event): void
    {
        $this->startedAt = hrtime(true);
        $this->meter()->createCounter('messaging.client.consumed.messages', '{message}')
            ->add(1, $this->attributes($event, 'receive'));
    }

    #[AsEventListener(event: WorkerMessageHandledEvent::class)]
    #[AsEventListener(event: WorkerMessageFailedEvent::class)]
    public function onFinish(WorkerMessageHandledEvent|WorkerMessageFailedEvent $event): void
    {
        $attributes = $this->attributes($event, 'process');
        if ($event instanceof WorkerMessageFailedEvent) {
            $error = $event->getThrowable();
            $error = $error instanceof HandlerFailedException ? ($error->getPrevious() ?? $error) : $error;
            $attributes['error.type'] = $error::class;
        }
        $this->meter()->createHistogram('messaging.process.duration', 's')
            ->record((hrtime(true) - $this->startedAt) / 1e9, $attributes);
    }

    #[AsEventListener]
    public function onRetry(WorkerMessageRetriedEvent $event): void
    {
        $this->meter()->createCounter('symfony.messenger.retries', '{retry}')
            ->add(1, $this->attributes($event, 'process'));
    }

    #[AsEventListener]
    public function onRunning(WorkerRunningEvent $event): void
    {
        $provider = Globals::meterProvider();
        if (hrtime(true) >= $this->flushAt && method_exists($provider, 'forceFlush')) {
            $this->flushAt = hrtime(true) + 1_000_000_000;
            $provider->forceFlush();
        }
    }

    private function meter(): MeterInterface
    {
        return Globals::meterProvider()->getMeter('app.messenger');
    }

    private function attributes(AbstractWorkerMessageEvent $event, string $operation): array
    {
        return [
            'messaging.system.name' => 'symfony_doctrine', // the broker behind the transport, such as rabbitmq
            'messaging.destination.name' => $event->getReceiverName(),
            'messaging.operation.name' => $operation,
            'messaging.operation.type' => $operation,
            'everr.messaging.message.type' => $event->getEnvelope()->getMessage()::class,
        ];
    }
}
```

- Set `messaging.system.name` (it replaced the deprecated `messaging.system` in semconv 1.45) from the app's actual transport: `rabbitmq` for AMQP, `aws.sqs` for SQS, a descriptive value such as `symfony_doctrine` or `redis` otherwise.
- The consumed counter counts every delivery, retries included. Final failures are failed deliveries minus retries.
- Pick the flush interval from exporter latency and freshness; one second is a ceiling, not a requirement.
- Neither upstream package emits `db.client.operation.duration` or `http.server.request.duration`. Don't add them unless asked: Everr computes request and query latency from spans.

## Queue Size

Use an existing Messenger worker by default. Sample count-aware receivers from `WorkerRunningEvent` after processing and on empty polls. Throttle reads per worker and flush after sampling so queue depth also works on its own.

```php
<?php

namespace App\Telemetry;

use OpenTelemetry\API\Globals;
use Psr\Log\LoggerInterface;
use Symfony\Component\DependencyInjection\Attribute\AutowireLocator;
use Symfony\Component\EventDispatcher\Attribute\AsEventListener;
use Symfony\Component\Messenger\Event\WorkerRunningEvent;
use Symfony\Component\Messenger\Transport\Receiver\MessageCountAwareInterface;
use Symfony\Contracts\Service\ServiceProviderInterface;

final class QueueDepth
{
    private int $nextSample = 0;

    public function __construct(
        #[AutowireLocator('messenger.receiver', indexAttribute: 'alias')]
        private ServiceProviderInterface $receivers,
        private LoggerInterface $logger,
    ) {}

    #[AsEventListener]
    public function onRunning(WorkerRunningEvent $event): void
    {
        $now = hrtime(true);
        if ($now < $this->nextSample) {
            return;
        }
        $this->nextSample = $now + 60_000_000_000;

        $provider = Globals::meterProvider();
        $gauge = $provider->getMeter('app.messenger')
            ->createGauge('symfony.messenger.queue.messages', '{message}');
        foreach (array_keys($this->receivers->getProvidedServices()) as $name) {
            try {
                $receiver = $this->receivers->get($name);
                if ($receiver instanceof MessageCountAwareInterface) {
                    $gauge->record($receiver->getMessageCount(), ['messaging.destination.name' => $name]);
                }
            } catch (\Exception $e) {
                $this->logger->warning('Queue depth unavailable for '.$name, ['exception' => $e]);
            }
        }

        if (method_exists($provider, 'forceFlush')) {
            $provider->forceFlush();
        }
    }
}
```

- The locator indexes receivers by transport alias, including countable failure transports. Each worker polls all of them. For large fleets, enable the listener on one existing replica. When several replicas report, use the most recent gauge per destination and retain its timestamp.
- Validate a nonempty queue, a drained queue (an explicit zero), and the failure transport against `messenger:stats`. Failed reads should leave a missing observation and allow processing to continue.
- Samples pause during long handlers or blocking receives and stop when all reporting workers exit. If the requirement includes observing backlog at zero workers, use an independent broker metric or scheduled poller.

## Validation

Follow `validation.md` and the runtime, per-trace error count, and database checks in `php.md`. Symfony-specific checks, with `<service>` replaced:

- Routes: request spans are named `<METHOD> <path template>` and carry `http.route` as the template; a 500 has status `Error`; a missing route is `GET` with no `http.route`.

```sql
SELECT SpanName, StatusCode, toString(SpanAttributes.`http.route`) AS route, toString(SpanAttributes.`url.path`) AS path
FROM traces
WHERE Timestamp > now() - INTERVAL 10 MINUTE AND ServiceName = '<service>' AND SpanKind = 'Server'
ORDER BY Timestamp DESC
LIMIT 20
```

- Errors: trigger an uncaught controller exception, a 404, a failing console command, and a Messenger message that exhausts its retries. Expect exactly one Error row for each, none for the 404 or the retries, all with `TraceId`.
- Messenger trace: a dispatching request's trace contains its `CONSUME` spans.

```sql
SELECT TraceId, countIf(SpanName LIKE 'CONSUME %') AS consume, countIf(SpanKind = 'Server') AS server
FROM traces
WHERE Timestamp > now() - INTERVAL 10 MINUTE AND ServiceName = '<service>'
GROUP BY TraceId
HAVING consume > 0
LIMIT 10
```

- Metrics: run a worker with `--time-limit`, then check `metrics_sum`, `metrics_histogram`, and `metrics_gauge`. `messaging.client.consumed.messages` must equal deliveries, `symfony.messenger.retries` the retries, and `symfony.messenger.queue.messages` must match `bin/console messenger:stats`.

```sql
SELECT MetricName, Attributes['messaging.destination.name'] AS destination, sum(Value) AS total
FROM metrics_sum
WHERE TimeUnix > now() - INTERVAL 10 MINUTE AND ServiceName = '<service>'
  AND MetricName IN ('messaging.client.consumed.messages', 'symfony.messenger.retries')
GROUP BY ALL
LIMIT 20
```

- Database: no query appears under both the `doctrine` and `pdo` scopes, and no literal values appear in `db.query.text` for user input.

## Pitfalls

The pitfalls in `php.md` apply too. Metric names use the `symfony.messenger.*` namespace because Everr's public ingest drops names starting with `everr.`.

- `messenger:consume --sleep` is in seconds.
