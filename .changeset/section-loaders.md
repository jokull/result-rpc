---
"result-rpc": minor
---

Start independent reads together with `runtime.load(procedure, input)` and `runtime.loadPaginated(procedure, list)`. Concurrent loads of the same key share a request.

Await `load.result` in a loader to decide whether to redirect, or await `load.dehydrate()` inside a Suspense boundary to stream that section. The snapshot includes only that query and carries declared failures such as `spot/not-found`. The [Next.js example](https://github.com/jokull/result-rpc/tree/main/examples/10-nextjs) streams the feed and stats independently.

[Alex (@KATT)](https://github.com/KATT)’s [raf-query](https://github.com/KATT/raf-query) inspired the loader API.
