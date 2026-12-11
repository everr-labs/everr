# Source Maps: Read Minified Browser Frames

Browser error stacks and profile frames are minified (`at e (https://shop.example/assets/index-BUoBlcxH.js:1:702)`). Never guess the original code from them. Resolve them with `app.symbolicate`, which reads the source maps the app uploaded with `everr sourcemaps upload`:

```sql
SELECT * FROM app.symbolicate(service = '<service.name>', version = '<service.version>', stack = '<stack text>')
```

One row per frame, innermost first (`frame` 0): the minified `fn`, `url`, `line`, `col`, then the original `file` (from the repository root), `orig_line`, `orig_col`, `name`, `function`, and the `repository` and `revision` the map was built from.

- `function`: the original name of the function the frame is in. It comes from the next frame's call site, so it needs a contiguous stack, and it is empty for the outermost frame.
- `name`: the original identifier at the frame's own position, often the function it calls. Empty when the position has none.

`service` and `version` must be the stack's own `ServiceName` and `service.version`. A map uploaded for another version is never used. `file = ''` means no map covers the frame: say which service and version lack maps, and do not guess.

`stack` can be a subquery that returns one string, so the stack never needs copying.

## An Error Stack

Find the error first (fingerprints in `SKILL.md`), then resolve its stack:

```sql
SELECT frame, fn, file, orig_line, orig_col, function
FROM app.symbolicate(
  service = 'web-shop',
  version = '1.4.0',
  stack = (
    SELECT any(toString(LogAttributes.`exception.stacktrace`))
    FROM logs
    WHERE ServiceName = 'web-shop' AND Timestamp > now() - INTERVAL 1 HOUR
      AND SeverityNumber >= 17
      AND toString(LogAttributes.`exception.message`) = 'cannot average an empty list'
  )
)
```

## Profile Frames

A browser profile frame keeps its script URL in `FileNames`, its line in `LineNumbers`, and its column in `Addresses`. Turn one sample's frames into a stack, leaf first. This resolves the heaviest stack in the window:

```sql
SELECT frame, file, orig_line, function
FROM app.symbolicate(
  service = 'web-shop',
  version = '1.4.0',
  stack = (
    SELECT arrayStringConcat(arrayMap((u, l, c) -> concat('at ', u, ':', toString(l), ':', toString(c)),
      FileNames, LineNumbers, Addresses), '\n')
    FROM profiles
    WHERE ServiceName = 'web-shop' AND SampleType = 'wall' AND Timestamp > now() - INTERVAL 1 HOUR
      AND ResourceAttributes['service.version'] = '1.4.0'
    ORDER BY arraySum(Values) DESC
    LIMIT 1
  )
)
```
