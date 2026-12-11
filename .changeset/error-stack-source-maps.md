---
"@everr/app": minor
"@everr/app-cloud": minor
---

The stack trace of a browser error now shows each minified frame at its original function, file, line and column, when source maps were uploaded for the error's service and version. The file links to the code at the revision the maps were built from. Frames that no map covers keep their minified text, and the Minified switch shows the stack as the browser wrote it. Copy puts on the clipboard the version you see. When no frame resolves, the section says which service and version have no source maps.
