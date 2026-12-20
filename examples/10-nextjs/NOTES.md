# 10-nextjs — result-rpc kitchen sink on the Next.js 16 App Router

The feed and stats start together and stream through separate Suspense
boundaries. The detail page sends a spot or its declared not-found error.
The browser uses the hydrated rows for pagination and optimistic updates.

Run `pnpm build` at the repo root first. Then, in `examples/10-nextjs`,

```bash
pnpm install --ignore-workspace   # own node_modules; builds better-sqlite3
pnpm dev                          # http://localhost:3000
pnpm build && pnpm start          # production build works too
```

The app: a feed of 30 seeded Japan travel spots (better-sqlite3 + Drizzle 1.0),
likeable rows, an "add spot" form with a UNIQUE(name) constraint, stats tiles,
and `/spots/spot-NN` detail pages.

## The integration recipe

### 1. Depending on the workspace build

The example uses Next 16.3.8, React 19.3 and the package at `file:../..`.
The local dependency uses the published export map. After rebuilding the
library, reinstall in this directory to refresh the packed copy.

### 2. Mounting the RPC handler — and the endpoint mismatch

`createFetchHandler` returns a plain `(Request) => Promise<Response>`, which is
literally the App Router route-handler signature:

```ts
// app/api/rpc/route.ts
import { rpcHandler } from "../../../src/server";
export const POST = rpcHandler;
export const dynamic = "force-dynamic";
```

**GOTCHA.** The handler matches the request _pathname_ against its `endpoint`
option, and that option defaults to `"/rpc"`. Next's convention puts route
handlers under `app/api/**`, i.e. `/api/rpc`. So both ends must be told:

```ts
// src/server.ts
createFetchHandler({ router, createContext, endpoint: "/api/rpc", ... })
// src/client.ts
fetchTransport({ url: "/api/rpc" })
```

Leave either at the default and every call fails. (09-waku needs neither line —
Waku's `_api/rpc.ts` lands on `/rpc` exactly.)

### 3. One runtime per render

```ts
// src/rsc.ts
export const getServerRuntime = cache(() => {
  const serverClient = createServerClient(router, { context: createContext() });
  const runtime = createQueryRuntime({ client: serverClient });
  cacheSignal()?.addEventListener("abort", runtime.clear, { once: true });
  return { runtime, serverClient };
});
```

The direct server client, HTTP handler and browser client derive their
contract version from the same procedures. If you supply `contractVersion`
yourself, use the same value in all three places or the browser will skip
the server snapshot.

### 4. Start both reads before rendering

```ts
const { runtime, serverClient } = getServerRuntime();
const feed = runtime.loadPaginated(serverClient.spots.feed, {});
const stats = runtime.load(serverClient.stats.overview, {});
```

In [app/page.tsx](app/page.tsx), each async `Section` awaits the snapshot
for its query inside a Suspense boundary. The form can render while both
queries run. `feed.dehydrate()` carries the rows and next cursor.
`stats.dehydrate()` carries the aggregate.

Use `result-rpc/query` to create the runtime on the server. Render
`ResultRpcHydrationBoundary` from `result-rpc/react` with the settled
snapshot. Both boundaries merge into the provider in `app/layout.tsx`.
Client components set `staleTime: 60_000` so the browser skips an
immediate refetch. That applies to a declared `spot/not-found` too.

## Browser verification

On a freshly seeded database:

| Check                                                  | Result                                                                                                                          |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| Cold load `/` — client `/api/rpc` calls on first paint | **0** (`performance.getEntriesByType("resource")`), 8 rows rendered, stats tiles filled                                         |
| "Load more"                                            | rows 8 → 16, meta `16 spots loaded · 2 pages`, **exactly 1** new `/api/rpc` call                                                |
| Like row 1                                             | `♥ 0 → ♥ 1` patched in place; row count stays 16 (no list refetch); "total likes" tile `331 → 332` via `.affects()`             |
| Client-side nav to `/spots/spot-01`                    | detail renders `♥ 1` with **0** further calls — the entity patch crossed the query boundary before the detail view ever fetched |
| Cold load `/spots/does-not-exist`                      | Shows the missing ID with **0** client calls                                                                                    |
| Cold load `/spots/spot-05`                             | renders server-prefetched, **0** client calls                                                                                   |
| `tryDb` + UNIQUE                                       | duplicate name → `spot/name-taken` → `"Fushimi Inari at dawn" already exists`                                                   |
| Insert a fresh name                                    | `.affects(feedContract)` refreshes the list and the spots tile goes `30 → 31`                                                   |

Screenshots in `./screenshots/`: `01-home-prefetched.png`, `02-load-more.png`,
`03-like-patched.png`, `04-detail.png`, `05-add-spot-conflict.png`,
`06-add-spot-inserted.png`.

## Client-boundary proof

`src/server.ts` plants a canary inside the like handler, compared against
_runtime input_ so the minifier cannot constant-fold it away:

```ts
const SERVER_SECRET = "NEXT_SECRET_marker_do_not_ship";
// …inside the handler:
if (input.id === SERVER_SECRET) return err(errors.notFound({ spotId: SERVER_SECRET }));
```

After `next build`:

```
grep -rl NEXT_SECRET_marker_do_not_ship .next/static/   → no matches
grep -rl NEXT_SECRET_marker_do_not_ship .next/server/   → .next/server/chunks/[root-of-the-server]__*.js
                                                          .next/server/chunks/ssr/_*.js
```

Absent from the entire client output, present where it belongs — so the
reference genuinely survives minification and the grep proves something.

Additional greps over `.next/static/`, all **0 files**: `better-sqlite3`,
`node:fs`, `spots.sqlite`, `INSERT INTO spots`, `tryDb`, `createFetchHandler`.

No client chunk contains Drizzle: the model checks
`typeof spots.$inferSelect` through a type-only import, which is erased before
bundling. The table builder and driver are not in the graph.

## FRICTION log

1. **LIBRARY-ADJACENT, WORKED AROUND — Turbopack empties the `drizzle-orm`
   barrel.** `drizzle-orm@1.0.0-rc.4`'s root entry is a pure re-export barrel
   with `"sideEffects": false`. In _every_ Next 16 server graph (route handler,
   RSC, SSR) Turbopack tree-shakes it to nothing: `import { asc, count, eq, sql }
from "drizzle-orm"` gives `undefined` for every name, and `import * as DZ`
   gives `undefined` for the namespace itself. Deep subpaths
   (`drizzle-orm/sqlite-core`, `drizzle-orm/sql/expressions/select`) are fine,
   and `next dev --webpack` is fine, so it is a Turbopack barrel-analysis bug,
   not drizzle's and not result-rpc's. Setting `experimental.optimizePackageImports:
[]` does **not** help. Fix:
   `turbopack.resolveAlias: { "drizzle-orm": "drizzle-orm/index.js" }`.
   Cost of not knowing: the failure surfaces only as
   `server/internal` + `TypeError: (void 0) is not a function` from inside a
   handler, i.e. an empty dehydrated payload and a page full of skeletons.
   `onInternalError` on `createServerClient` was what made it findable — worth
   wiring in any RSC integration while bringing it up.

2. **Turbopack rejects `new URL("../x.sqlite", import.meta.url)`.** It reads
   that as a static asset reference and fails the build with
   `Module not found: Can't resolve '../spots.sqlite'` — before the file
   exists. `src/db.ts` uses `join(process.cwd(), "spots.sqlite")` instead
   (09-waku's `fileURLToPath(new URL(...))` works fine under Vite).

3. **Endpoint mismatch.** See §2 above. Nothing warns you; the client just gets
   a 404 body it cannot decode. Worth a line in the RSC guide.

4. **`file:` dependency staleness.** `file:../..` is a _packed snapshot_, not a
   live symlink. Rebuilding the library at the repo root does not update the
   example until you reinstall. Good for realism (you get the published
   `exports` map, which is a stronger test than aliases), mildly annoying in a
   tight edit loop.

5. **`import type { AppContext } from "./server"` in the contract.** Fine —
   SWC erases it — but note `src/server.ts` also does `import "server-only"`.
   The type-only edge does not drag that in, and the canary grep confirms it.

6. **`.js` import specifiers.** Copied from 09-waku (NodeNext style) they were
   stripped to extensionless, which is what a Next/`bundler`-resolution project
   expects. Both work under Turbopack; extensionless matches the ecosystem.

Everything else — route handlers, `cache()`, `loading.tsx`, `params` as a
Promise, `dynamic = "force-dynamic"`, the `"use client"` directive on
`result-rpc/react` — behaved exactly as documented, in dev and in
`next build && next start`.
