# result-rpc

## 0.6.0

### Minor Changes

- 3f29e01: **Breaking:** Require Node.js 22.18 or newer and move the wire serializer to devalue 6.

  Upgrade Node before installing. The minimum moves from `20.19.5` to `22.18.0`. Existing wire payloads still work. The serializer now escapes unpaired UTF-16 surrogates so they survive UTF-8 transport. This release also updates `@tanstack/query-core` to `^5.104.0` and `temporal-polyfill` to `^1.0.5`.

- 8abe506: **Breaking:** Give each route a nonempty name without dots. Result-rpc joins route names with dots on the wire. Both `{ "posts.list": list }` and `{ posts: { list } }` used to register as `posts.list`, so one handler could replace the other. Use the nested form. Contracts and executable routers now reject ambiguous names at construction.
- 9b18fcb: Start independent reads together with `runtime.load(procedure, input)` and `runtime.loadPaginated(procedure, list)`. Concurrent loads of the same key share a request.

  Await `load.result` in a loader to decide whether to redirect, or await `load.dehydrate()` inside a Suspense boundary to stream that section. The snapshot includes only that query and carries declared failures such as `spot/not-found`. The [Next.js example](https://github.com/jokull/result-rpc/tree/main/examples/10-nextjs) streams the feed and stats independently.

  [Alex (@KATT)](https://github.com/KATT)’s [raf-query](https://github.com/KATT/raf-query) inspired the loader API.

- 8abe506: Direct server clients can pass `{ lastEventId }` as the second argument to a resumable subscription. A query runtime reconnecting to the same handler now passes the last event ID just as it does over HTTP.

### Patch Changes

- 3ebb171: Hydration no longer notifies existing readers during React render. New keys are available on the first paint. Updates to existing keys merge after commit. This fixes React’s “Cannot update a component while rendering a different component” warning with nested boundaries.

  `cache.update` and optimistic writes brand entities even when the slot was empty. Hydration round-trips cached values through the output codec so a transforming `wire.codec` keeps its application value.

- 9b18fcb: A single mutation now refetches each matching active query once, even when several `touch()`, `.writes()` and `.affects()` declarations match the same list. Inactive queries wait for their next reader.
- 3f29e01: Remove the `postinstall` script from the published package. It ran `bun run build` inside the consumer's `node_modules/result-rpc`, which fails (`bun` or `tsdown` not found) on any package manager that runs dependency lifecycle scripts, such as npm 10. The package ships a prebuilt `dist`, so no install-time build is needed.
- 8abe506: A lost response could run a mutation twice if the browser went offline while the request was in flight. The fetch and batch transports now report `client/offline` only when they know they never sent the request. A network failure after dispatch leaves the outcome unknown. Check the server before retrying a non-idempotent write.

  - Starting a second mutation on one observer keeps the new result and cache updates when the first call finishes late. Rolling back an optimistic update restores an empty slot and preserves later edits.
  - Query keys for `wire.record` inputs ignore insertion order. `.affects()` targets the declared query even when another procedure uses the same codecs.
  - Idle server runtimes and providers abandoned by Suspense release their listeners. Hydration checks cached values before notifying readers, preserves newer local data and respects `staleTime` for declared failures on mount.
  - Queries can return `undefined`. Tagged errors support transforming codecs and typed arrays.
  - Oversized subscription events now close the handler and report the failure in sequence. Closing a direct server subscription aborts the handler's signal. A direct call cancelled before dispatch skips the handler, and cancelling an in-flight mutation runs its `onCancel` cleanup.

## 0.5.0

### Minor Changes

- c0f987c: Add `wire.codec`, a transformation codec factory, and native Temporal wire codecs.

  `wire.codec({ id, wire, encode, decode })` builds a codec whose application value differs from its wire value — the canonical example is a calendar date: the domain speaks a `{ year, month, day }` record, the wire speaks `"2026-08-07"`. The factory composes through the declared `wire` codec on both sides (an encoded value the wire codec rejects never reaches the serializer; garbage never reaches the custom decoder) and its schema digest is `codec(<id>, <wire schema>)`, so the contract fingerprint changes with either.

  The eight calendar- and clock-oriented Temporal classes — `plainDate`, `plainDateTime`, `plainTime`, `plainYearMonth`, `plainMonthDay`, `instant`, `zonedDateTime`, `duration` — are now native wire citizens, equal to `date`: devalue carries each as its canonical ISO string and revives it with `Temporal.X.from`. The serializer imports `temporal-polyfill/global`, so revival works on runtimes without native Temporal (and never shadows a native one). `Temporal.TimeZone` and `Temporal.Calendar` are identifier strings in the spec and travel as plain `wire.string`.

  `success` and `failure` (the `DecodeResult` constructors) are now exported for custom codec authors.

## 0.4.0

### Minor Changes

- bf54f2d: Stop re-exporting the better-result algebra. `gen`, `map`, `mapError`, `andThen`, `match`, `matchError`, `tap`, `tapError`, `tapBoth`, `all`, `tryRecover`, `unwrap`, `unwrapOr`, `tryCatch`, `tryPromise`, `isOk`, and `isErr` are no longer exported from `result-rpc` — they were better-result's, re-exported unchanged, and the single import surface blurred the ownership line between the two packages (`gen` looked like a result-rpc primitive but is better-result's generator).

  The algebra now comes from better-result:

  ```ts
  import { Result, matchError } from "better-result"; // the algebra
  import { ok, err, server, contract, defineErrors } from "result-rpc"; // the boundary
  ```

  Migrate: `gen(fn)` → `Result.gen(fn)`, `map(r, f)` → `Result.map(r, f)`, `andThen(r, f)` → `Result.andThen(r, f)`, `tryCatch(o)` → `Result.try(o)`, `isErr(x)` → `Result.isError(x)` (better-result's guard static is `isError`, not `isErr`), and so on. `matchError` is unchanged in call shape, imported from better-result.

  `ok`/`err` stay on result-rpc — they are the boundary's constrained construction primitives (`err` rejects non-tagged errors at construction), and the constrained types (`Result`, `Ok`, `Err`, `InferErr`, `InferOk`, `GenErr`) stay. Handlers fold foreign error lanes into declared tags themselves; the `.handler()` return type — not a re-export — is the compiler-checked enforcement.

  Also removed: the `result-rpc/db` entry point (`tryDb`, `dbErrors`, `DbError`). Database error handling moved to [db-result](https://github.com/jokull/db-result) — a driver-agnostic Result boundary on better-result with a wider `db/*` vocabulary (constraints, contention, connection, syntax), safe-retry policy, and `tryDb` per driver (`db-result/pg`, `/sqlite`, `/d1`, `/mysql2`, `/mssql`). Fold its tags into declared domain errors at the handler boundary with `matchErrorPartial`; the procedure contract guards the lane, so the work is mechanical.

## 0.3.0

### Minor Changes

- b8ddbf2: **Rearchitect on better-result 3.0 (breaking).** result-rpc de-vendors its
  Result algebra. `better-result@^3.0.0` is now a **peer dependency** — one
  shared `Ok`/`Err` class across your app, because the boundary validates
  handler returns with `instanceof` and zero-copy adoption requires the Result
  you construct to be the class result-rpc checks. `Ok`/`Err` class instances,
  composition, `Result.codec`, generator behavior, and Panic semantics are all
  better-result's. result-rpc owns the RPC boundary rule — only declared,
  serializable, reifiable tagged errors may enter or leave a procedure.

  **Breaking changes**

  - **Results are better-result instances with a `status` discriminant.** The
    `.ok` boolean property and frozen plain objects are gone.

    ```diff
    - if (result.ok) return result.value;
    - if (!result.ok) return result.error.data.id;
    + if (result.status === "ok") return result.value;
    + if (result.isErr()) return result.error.data.id; // isOk()/isErr() narrow
    ```

  - **The public Result type constrains the error channel:**
    `Result<T, E extends AnyTaggedError>`. `Result<T, string>` fails statically
    and at the runtime boundary. Framework-internal paths still use
    `Result<unknown, AnyTaggedError>`.
  - **`gen` follows better-result:** bodies return a Result (`return ok(x)`);
    `return yield* err(x)` fails a block explicitly. `GenErr` is re-exported.
  - **`all` is tuple-only** (better-result's `Result.all`); the record form is
    gone — compose with `all([...])` + `map` instead.
  - **`tryCatch` / `tryPromise` are passthroughs of `Result.try` /
    `Result.tryPromise`** (the `{ try, catch }` options form) — importable
    from result-rpc, so the throwing boundary needs no second import from
    better-result.
  - **Renames / removals:**
    - `orElse` → `tryRecover`
    - `getOrElse` → `unwrapOr` (value fallback) or `match` (error-aware fallback)
    - type exports `AllValues`, `AllErrors`, `ErrorHandlers` removed (upstream
      types replace them); `InferErr` / `InferOk` are newly exported for
      spelling a procedure's error channel / success value
  - **Breaking wire format (pre-1.0, no protocol version bump):** the response
    envelope is `{ status: "ok" | "error", ... }` (was `{ ok: boolean }`).
    result-rpc ships both sides of the wire and has no external clients, so
    before 1.0 a breaking protocol change is just a breaking change —
    `PROTOCOL_VERSION` stays 1 and content types stay `sv=1`. Client and server
    update together.
  - **Per-procedure Result codec:** handler Results are validated and
    reconstructed through `Result.codec` + Standard Schema adapters around the
    output wire codec and the declared error registry. Counterfeit, foreign,
    private, and malformed errors are sanitized framework failures, never
    domain errors.
  - **Panic semantics:** a Result callback that throws becomes a better-result
    `Panic` — sanitized to `server/internal` at the boundary; the cause reaches
    server-side observability, never the wire.

  **Adopting upstream better-result results**

  A better-result Result whose error is already a result-rpc tagged error flows
  into a procedure handler unchanged (zero-copy) — declare the error in
  `.errors({ ... })` and return it. A foreign error folds in one explicit step
  before the boundary:

  ```ts
  const result = await repository.findUser(id);
  return result.mapError((cause) =>
    RepositoryUnavailable({ operation: "findUser", causeName: cause.name }),
  );
  ```

  There is deliberately no `adoptResult` helper — the constrained `Result` type
  plus `mapError` is the whole workflow.

  **Migration checklist**

  1. Install `better-result@^3.0.0` alongside (npm ≥ 7 / pnpm install it as
     the peer automatically).
  2. Replace `.ok` with `status === "ok"` / `isOk()` / `isErr()`.
  3. In `gen` bodies, return `ok(...)` (or `return yield* err(...)` to fail).
  4. Replace `orElse` → `tryRecover`, `getOrElse` → `unwrapOr` or `match`.
     `tryCatch` / `tryPromise` are passthroughs — same `{ try, catch }` call
     shape as better-result's `Result.try` / `Result.tryPromise`.
  5. Rebuild the client (the wire envelope shape changed; old clients and new
     servers are mutually `client/protocol-violation` / `server/bad-request`).

  Migration notes and worked examples: the docs'
  [Result composition](/concepts/results/) page and
  [FAQ](/reference/faq).

- 9fefd38: Add `wire.enum(["open", "closed"])` for non-empty string literal unions. It
  infers the literal union without `as const` and preserves the contract identity
  of the equivalent `wire.union` of `wire.literal` codecs.

### Patch Changes

- b19d4e7: Make the bundled coding-agent skill discoverable from npm and the docs, and
  route new integrations through client-boundary, external-I/O, type-inference,
  rich-wire-value, and query-freshness guidance before code is written.

## 0.2.0

### Minor Changes

- 290ee5e: **Breaking: `mutate()` no longer returns a `Result`.** It returns `void` and never rejects. The awaiting form is now `mutateAsync(input)`, which returns `Promise<Result<…>>` and rejects with the `cancelled` and `claimed` control signals as `mutate` used to.

  This is the split TanStack Query established, and it exists because the old single call could not be both. A fire-and-forget call site has nowhere to put a rejection: our own documented `onChange={(e) => void assign.mutate({ … })}` was an unhandled rejection the moment any mounted shell claimed the failure, and was correct only in an app where nothing claimed.

  To migrate: **add `Async` wherever you awaited the result.** Call sites that did not await — including any that carried a `.catch(() => undefined)` to swallow control signals — can drop the incantation and stay on `mutate`.

  ```diff
  - const result = await rename.mutate({ id, title });
  + const result = await rename.mutateAsync({ id, title });

  - void assign.mutate({ issueId, assigneeId }).catch(() => undefined);
  + assign.mutate({ issueId, assigneeId });
  ```

- 290ee5e: **Added `wire.nullable(codec)`**, the union that was being written by hand. It builds `wire.union([codec, wire.null])`, so the encoding and the contract digest are unchanged.

### Patch Changes

- 290ee5e: **A declared domain failure now dehydrates and hydrates.** An RSC prefetch of a row that does not exist renders its `not-found` state on first paint at zero client requests, instead of server-rendering an empty body and only answering after a round trip. The failure comes back reified through the procedure's error registry, so it narrows, matches, and is claimed by shells exactly as a live one is.

  Framework and transport failures (`client/*`, `server/*`) are still excluded: they describe one attempt on one machine, and baking one in would replace a fetch the browser can retry with a verdict it cannot.

- 290ee5e: **`$satisfies` no longer fails on `readonly`.** Model types are compared modulo `readonly`, so a codec decoding to `readonly string[]` matches a source column typed `string[]`. Wire codecs decode readonly by design, so this fired on correctly-aligned schemas — a false positive.

  Nullability strictness is unchanged: `string` against `string | null` is still a mismatch. The diagnostic now names every offending field and prints both sides as literal text rather than as a structural type the compiler would collapse to an alias name. It appears directly on the bare `.$satisfies<Source>()` call; no hover or deliberately wrong argument is needed to reveal it.

  In a project compiled without `strictNullChecks`, the message is now readable rather than TS2589 ("Type instantiation is excessively deep and possibly infinite"), and it says outright that nullability was not compared — because without that flag the compiler cannot tell a nullable column from a non-nullable one, and that is most of what this assertion exists to check.
