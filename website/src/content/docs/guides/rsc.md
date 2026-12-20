---
title: "React Server Components"
description: "Prefetch on the server, hydrate into the client cache — no loading flash, no waterfall, and server-rendered rows a client mutation still patches by identity."
---

Start the queries a route needs in its loader or page. Each section can
then stream as soon as its own data arrives. The browser gets the same
[entities](/concepts/entities/) and declared errors it would have received
from the RPC endpoint.

## One runtime per request

Use the direct server client to run procedures in process. React's `cache()`
shares the runtime across Server Components for one request. With React 19.2
or newer, [`cacheSignal()`](https://react.dev/reference/react/cacheSignal)
lets you cancel pending reads when the render ends.

```tsx
// app/rsc.ts
import { cache, cacheSignal } from "react";
import { createServerClient } from "result-rpc/server";
import { createQueryRuntime } from "result-rpc/query";
import { appRouter, buildContext } from "@app/server";

export const getServerRpc = cache(() => {
  const client = createServerClient(appRouter, { context: buildContext() });
  const runtime = createQueryRuntime({ client });
  cacheSignal()?.addEventListener("abort", runtime.clear, { once: true });
  return { client, runtime };
});
```

Use `result-rpc/query` for the runtime. The `result-rpc/react` entry carries
`"use client"`. A Server Component can render a component from that entry,
such as `ResultRpcHydrationBoundary`.

## Stream each section as it settles

The [Next.js example](https://github.com/jokull/result-rpc/tree/main/examples/10-nextjs)
starts the feed and stats in the page. If the stats take two seconds, the
feed can still arrive in the first chunk.

```tsx
import { Suspense, type ReactNode } from "react";
import type { DehydratedQueryRuntime } from "result-rpc/query";
import { ResultRpcHydrationBoundary } from "result-rpc/react";
import { getServerRpc } from "@app/rsc";
import { Feed, StatsBar } from "./sections";

async function Section({
  state,
  children,
}: {
  state: Promise<DehydratedQueryRuntime>;
  children: ReactNode;
}) {
  return <ResultRpcHydrationBoundary state={await state}>{children}</ResultRpcHydrationBoundary>;
}

export default function Page() {
  const { client, runtime } = getServerRpc();
  const feed = runtime.loadPaginated(client.spots.feed, {});
  const stats = runtime.load(client.stats.overview, {});
  return (
    <>
      <Suspense fallback="Loading stats…">
        <Section state={stats.dehydrate()}>
          <StatsBar />
        </Section>
      </Suspense>
      <Suspense fallback="Loading feed…">
        <Section state={feed.dehydrate()}>
          <Feed />
        </Section>
      </Suspense>
    </>
  );
}
```

Concurrent loads of the same key share one request. The first call supplies
the fetch options. Each load captures its query when it settles. Calling
`dehydrate()` on it returns a promise for that snapshot, excluding other
reads made on the server. Only pass the resolved snapshot across the client
boundary. It contains `{ v, serializer, contract, payload }`.

To make a routing decision, inspect `await load.result` before returning the
page. A paginated load returns the rows and keeps the cursors in the snapshot.
For a page that sends the whole cache at once, `await runtime.prefetch(...)`
and `runtime.dehydrate()` still work.

[Alex (@KATT)](https://github.com/KATT)'s
[raf-query loaders](https://github.com/KATT/raf-query/pull/230) inspired this
API. His [raf-effect-atom](https://github.com/KATT/raf-effect-atom)
uses the React request lifetime to clean up server work.

## Read a declared error on the first paint

A missing user can render the same way on the server and in the browser.

```tsx
import { getServerRpc } from "@app/rsc";
import { ResultRpcHydrationBoundary } from "result-rpc/react";
import { UserDetail } from "./user-detail";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { client, runtime } = getServerRpc();
  const { id } = await params;
  const user = runtime.load(client.users.get, { id });
  return (
    <ResultRpcHydrationBoundary state={await user.dehydrate()}>
      <UserDetail id={id} />
    </ResultRpcHydrationBoundary>
  );
}
```

```tsx
// user-detail.tsx — a client component
"use client";
import { useResultQuery } from "result-rpc/react";
import { client } from "@app/client";

export function UserDetail({ id }: { id: string }) {
  const user = useResultQuery(client.users.get, { id }, { staleTime: 60_000 });
  if (user.state === "pending") return <UserSkeleton />;
  if (user.state === "failure") {
    return user.error._tag === "user/not-found" ? (
      <p>User not found</p>
    ) : (
      <p>Could not load user</p>
    );
  }
  return <h1>{user.value.name}</h1>;
}
```

The `ResultRpcProvider` still wraps your app once (usually in the root layout's
client boundary), owning the client runtime. The hydration boundary feeds it.

## Set a `staleTime` on prefetched queries

Server-prefetched data arrives with the timestamp it was fetched. With the
default `staleTime` of `0` it is immediately stale, so the client revalidates in
the background on mount — correct, but a wasted round-trip when you just rendered
it. Give prefetched queries a `staleTime` so the server data is trusted for a
window and the first mount makes **zero** client requests — no loading flash
and no immediate refetch.

This is browser query freshness, not an HTTP or CDN cache directive. See
[Freshness, fetch state, and backend caching](/concepts/react/#freshness-fetch-state-and-backend-caching)
for the canonical distinction.

## Nested boundaries merge

Each route segment can render its own boundary. New keys merge before the
children render. Keys with existing readers merge after React commits, so a
sibling never gets an update during render.

```tsx
<ResultRpcHydrationBoundary state={layoutRuntime.dehydrate()}>
  <Nav />
  <ResultRpcHydrationBoundary state={pageRuntime.dehydrate()}>
    <Content />
  </ResultRpcHydrationBoundary>
</ResultRpcHydrationBoundary>
```

## The entity payoff

Hydrated queries are indexed in the [entity cache](/concepts/entities/) exactly
as fetched ones are — the dehydrated data is re-decoded through each output
codec on hydrate, which re-brands its entities. So a server-rendered user row
and a client mutation that returns that same `user` entity are connected: the
mutation patches the row in place, at one request, with no refetch — even though
no client component ever fetched it. Server rendering does not cost you the
live-update behavior; it seeds it.

## Deploy skew is survived, not crashed

If the server and client bundles briefly disagree on the serializer or contract
version across a deploy, the boundary **skips** hydration (with a dev warning)
and the client fetches fresh, rather than throwing during render and taking down
the tree. A stale server payload never renders as if it were current.

## Calling procedures on the server

`createServerClient` runs procedures in-process. Use it for server rendering,
server actions, and background jobs. It keeps everything that decides whether a
call is _correct_ — the middleware chain and its context, input validation,
output encode/decode (which also brands entities), and the sanitization of
private errors into `server/internal` — and drops only the transport: no
serializer round trip, no HTTP envelope, no contract digest, no retry, no
batching.

Wire-faithful tests use `createParityClient` from `result-rpc/testing` instead.
That client crosses the serializer, protocol envelope, fetch handler, and
browser decoder so tests prove a value survives the trip.

The constructors also expose different error types:

```ts
// createParityClient / createBrowserClient
DocNotFound |
  Unauthorized |
  ServerInternal |
  ServerBadRequest |
  Offline |
  NetworkFailure |
  Timeout |
  HttpFailure |
  ProtocolViolation |
  DecodeFailure |
  Stale;

// createServerClient — what is actually reachable in-process
DocNotFound | Unauthorized | ServerInternal | ServerBadRequest;
```

The client-boundary tags are gone because they are unreachable, not because
they were hidden: there is no socket to drop, no `navigator` to report offline,
and no second build to drift from. That narrowing is what makes an exhaustive
`matchError` in a server component three arms instead of a dozen.

## Shells do not exist on the server

`result-rpc/react` is a client entry, and claiming is React context. A server
component can render `<ResultRpcHydrationBoundary>` as a client reference, but
it cannot _use_ a shell — and what shells do (pause and resume on reconnect,
redirect to login, hold and drain) only means something in a live browser.

So a server component sees the complete union and handles it itself. You have
three honest options:

1. **Ignore the failure.** Legitimate, and usually right. A declared domain
   failure hydrates (see below), so the browser paints it without asking. A
   transport failure does not, so the client mounts that query cold, fetches
   once, and the shells own the failure _there_ — live, and retryable.
2. **Handle the outcomes that belong to the response.** Some failures deserve a
   server answer: `notFound()` on `doc/not-found`, `redirect("/login")` on
   session expiry, a 500 page on `server/internal`. These are framework
   primitives, and they beat a client shell — right status code, no flash, no
   wasted round trip.
3. **Do not try to reproduce shells.** Pause/resume, offline banners, and
   session-expiry-with-return-to need a client.

The rule of thumb: **server components own the failures that change the HTTP
response; shells own the failures that change the UI.**

> **Mutations from server actions lose the cache.** A mutation called through a
> direct caller executes normally and returns its `Result`, but its cache
> declarations are inert — `.affects()`, entity patching, and `touch` are
> client-runtime behaviors, and there is no client cache on a server. The write
> lands; the browser's cache learns nothing about it. Refresh the route, or
> perform the mutation from the client where the machinery lives.

## Declared failures hydrate; transport failures do not

The split follows from the library's first pillar: **a declared domain error is
a value**, and `dehydrate()` carries values.

`doc/not-found` is not a failed prefetch. It is the answer — the same answer the
client would get, arrived at on the server, and it hydrates like any success. A
detail page for a row that does not exist renders "not found" on **first paint,
at zero client requests**. It comes back reified through the procedure's error
registry, so it narrows, matches, and is [claimed by a
shell](/concepts/shells/) exactly as a live failure would be.

`client/network-failure` is the opposite in kind. It describes one attempt on
one machine — the server's — and baking it into the payload would replace a
fetch the browser can retry with a verdict it cannot. So framework and transport
failures are still left out, and that query mounts cold and fetches once.

The rule is the tag: every error _you_ declared on the procedure hydrates; the
built-in `client/*` and `server/*` failures do not.

Two details worth knowing if you inspect a payload. A retry detail about one
attempt (`fetchFailureReason`) is dropped rather than translated — it is
bookkeeping about a machine that is now gone. And the error crosses as its wire
form, the same shape the transport would have sent, because the serializer
rejects class instances by design; it is reconstructed on the way back in.

## Pass values through component props, not Results

The hydration boundary above is a result-rpc boundary: it owns a versioned codec
and knows how to reconstruct supported runtime values. An ordinary RSC prop or
Next server-action/RPC payload does not. Do not pass a `Result` or `TaggedError`
through one and expect its iterator, definition identity, or `Error` prototype to
survive.

Unwrap at the server/client component boundary:

```tsx
const result = await serverClient.users.get({ id });

if (result.status === "error") return <MissingUser id={id} />;
return <UserDetail initialUser={result.value} />;
```

When the browser needs the full Result API, let the result-rpc client make the
call or use `runtime.dehydrate()` for successes and declared failures. The library promises
faithful runtime behavior across its own wire, not arbitrary serialization.

## Per-framework mounting

The pattern is identical everywhere; only the mount point and the prefetch site
move. Three worked examples ship in the repo:

| Example             | Framework                | Prefetch happens in    | RPC handler mounts at                |
| ------------------- | ------------------------ | ---------------------- | ------------------------------------ |
| `09-waku`           | Waku (RSC)               | async server component | `src/pages/_api/rpc.ts` → `/rpc`     |
| `10-nextjs`         | Next.js App Router (RSC) | async server component | `app/api/rpc/route.ts` → `/api/rpc`  |
| `11-tanstack-start` | TanStack Start (SSR)     | route **loader**       | `src/routes/api.rpc.ts` → `/api/rpc` |

Three traps worth knowing before you wire your own:

- **Match the endpoint on both ends.** The library defaults to `/rpc`, but
  Next.js and TanStack Start mount route handlers under `/api/`. Set both
  `endpoint` on `createFetchHandler` _and_ `url` on `fetchTransport`, or every
  call 404s silently.
- **TanStack Start reserves `src/server.ts` and `src/client.ts`.** It resolves
  those paths as its own optional entries, so the file names used by every other
  result-rpc example silently hijack them (the symptom is an opaque
  `Cannot read properties of undefined (reading 'fetch')`). Name them
  `rpc-server.ts` / `rpc-client.ts` there.
- **In TanStack Start, loaders are isomorphic — that is a client-boundary
  hazard.** A loader that imports your database module directly typechecks and
  works in dev SSR, then ships your database to the browser on the first client
  navigation. There is no `'use client'` directive to protect you here: put the
  server wall at a `createServerFn`, and re-read
  [The client boundary](/concepts/client-boundary/).

All three exercise the same app end to end — prefetched paginated feeds,
skeleton fallbacks, mutations patching server-rendered rows, and a
db-result constraint surfacing as a domain error — so you can diff them to see
exactly what the framework changes and what it doesn't.
