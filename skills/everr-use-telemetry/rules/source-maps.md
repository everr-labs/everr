# Source Maps: Read Minified Browser Frames

Browser error stacks and profile frames are minified (`at e (https://shop.example/assets/index-BUoBlcxH.js:1:702)`). Never guess the original code from them. Resolve them with `app.symbolicate`, which reads the source maps the app uploaded with `everr sourcemaps upload`:

```sql
SELECT * FROM app.symbolicate(service = '<service.name>', version = '<service.version>', stack = '<stack text>')
```

One row per frame, innermost first (`frame` 0): the minified `fn`, `url`, `line`, `col`, then the original `file` (from the repository root), `orig_line`, `orig_col`, `name`, `function`, and the `repository` and `revision` the map was built from.

- `function`: the original name of the function the frame is in. It comes from the next frame's call site, so it needs a contiguous error stack, and it is empty for the outermost frame. Never use it for profile frames.
- `name`: the original identifier at the frame's own position, often the function it calls. Empty when the position has none. Never use it as a profile frame's name.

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

A browser profile frame points at where its function is defined (the `(` of its parameters), not at the line that ran. Its `file` and `orig_line` from `app.symbolicate` are right: they locate the function. Do not take its name from `name` or `function`. The Profiles UI shows each frame's original name; to get one in SQL, use the query below.

A frame keeps its minified name in `FunctionNames`, its script URL in `FileNames`, its line in `LineNumbers`, and its column in `Addresses`. `FileNames` is empty for `(program)`, the time outside JavaScript, and for a builtin such as `now`. Locate the script frames of the heaviest sample that has any, leaf first:

```sql
SELECT frame, fn, url, line, col, file, orig_line
FROM app.symbolicate(
  service = 'web-shop',
  version = '1.4.0',
  stack = (
    SELECT arrayStringConcat(arrayFilter(x -> x != '', arrayMap((f, u, l, c) ->
      if(u = '', '', concat('at ', f, ' (', u, ':', toString(l), ':', toString(c), ')')),
      FunctionNames, FileNames, LineNumbers, Addresses)), '\n')
    FROM profiles
    WHERE ServiceName = 'web-shop' AND SampleType = 'wall' AND Timestamp > now() - INTERVAL 1 HOUR
      AND ResourceAttributes['service.version'] = '1.4.0'
      AND arrayExists(u -> u != '', FileNames)
    ORDER BY arraySum(Values) DESC
    LIMIT 1
  )
)
```

A frame's original name is the named segment where its minified name (`fn`) ends at the frame's column, or one column earlier for `t=e=>`. A frame with no minified name stays anonymous. Set the first line to the frame and run:

```sql
WITH 'web-shop' AS svc, '1.4.0' AS ver, 'https://shop.example/assets/index-CBEJCchg.js' AS url, 't' AS fn, 1 AS ln, 774 AS col,
  (
    SELECT argMax(map_id, (version = ver, uploaded_at))
    FROM app.source_maps
    WHERE service = svc AND version IN (ver, '') AND bundle_path = path(url)
  ) AS map
SELECT if(argMax(name, gen_col) != '', argMax(name, gen_col), fn) AS original_name
FROM app.source_map_segments
WHERE map_id = map AND gen_line = ln AND name != ''
  AND match(fn, '^[A-Za-z_$][A-Za-z0-9_$]*$')
  AND gen_col IN (col - length(fn), col - length(fn) - 1)
```
