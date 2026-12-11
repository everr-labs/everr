---
"@everr/app": minor
"@everr/app-cloud": minor
---

Everr now accepts source map uploads from `everr sourcemaps upload` at `POST /api/source-maps`, with an API key that can manage resources as code or a signed-in session. A map can be up to 32 MiB and 2,000,000 segments, and uploading the same build again is safe. Uploaded maps resolve minified browser stacks with `app.symbolicate` in SQL.
