// Exercise the built public entry points in a fresh Node process. Connectivity,
// GC and the React server renderer need an isolated environment.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as tick, setTimeout as delay } from "node:timers/promises";
import { spawnSync } from "node:child_process";
import { PassThrough } from "node:stream";
import { renderToPipeableStream } from "react-dom/server";
import { createElement, createRef, Suspense, use, useImperativeHandle } from "react";
import { act, create } from "react-test-renderer";
import { focusManager, onlineManager } from "@tanstack/query-core";
import { parse, stringify } from "devalue";
import { defineModel, err, error, failure, ok, rpc, success, wire } from "result-rpc";
import { serverRpc as server, createServerClient, createFetchHandler } from "result-rpc/server";
import {
  batchFetchTransport,
  createBrowserClient,
  fetchTransport,
  isCancelled,
} from "result-rpc/client";
import { createQueryRuntime } from "result-rpc/query";
import {
  ResultRpcProvider,
  ResultRpcHydrationBoundary,
  useResultQuery,
  useResultMutation,
  useResultSubscription,
  useResultPaginatedQuery,
} from "result-rpc/react";
import { createFixtureClient, createParityClient } from "result-rpc/testing";

const parity = (procedures) => createParityClient(server.router(procedures), { context: {} });
const localFetch = (router, createContext = () => ({})) => {
  const handle = createFetchHandler({ router, createContext });
  return (url, init) => handle(new Request(url, init));
};
const url = "https://local.example.test/rpc";
const runtimeFor = (t, client) => {
  const runtime = createQueryRuntime({ client });
  t.after(() => runtime.clear());
  return runtime;
};
const listeners = () => [focusManager.listeners.size, onlineManager.listeners.size];

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// Model the order of a network rejection, navigator.onLine changing, and
// the queued offline event. All three orders run against a real RPC handler.
const events = new EventTarget();
globalThis.addEventListener = events.addEventListener.bind(events);
globalThis.removeEventListener = events.removeEventListener.bind(events);
let online = true;
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    get onLine() {
      return online;
    },
  },
});
function setOnline(value) {
  online = value;
  events.dispatchEvent(new Event(value ? "online" : "offline"));
}

async function droppedResponse(t, makeTransport, eventOrder, mutationOptions) {
  setOnline(true);
  t.after(() => setOnline(true));
  let writes = 0;
  const increment = rpc.procedure().output(wire.number).mutation();
  const router = server.router({
    increment: server.implement(increment).handler(() => ok(++writes)),
  });
  const handle = localFetch(router);
  const transport = makeTransport({
    url,
    fetch: async (address, init) => {
      const response = await handle(address, init);
      if (writes > 1) return response;
      if (eventOrder === "early") setOnline(false);
      if (eventOrder === "late") {
        online = false;
        setImmediate(() => {
          setOnline(false);
          setImmediate(() => setOnline(true));
        });
      }
      throw new TypeError("Response lost after the handler committed");
    },
  });
  const client = createBrowserClient({ contract: rpc.contract({ increment }), transport });
  const result = await runtimeFor(t, client)
    .mutation(client.increment, mutationOptions)
    .mutateAsync({});
  await tick();
  await tick();
  return { writes, outcome: result.error?._tag ?? "ok" };
}

test("lost response while online produces one write", async (t) => {
  const result = await droppedResponse(t, fetchTransport, "online");
  assert.deepEqual(result, { writes: 1, outcome: "client/network-failure" });
});

test("offline event processed before rejection produces one write", async (t) => {
  const result = await droppedResponse(t, fetchTransport, "early");
  assert.deepEqual(result, { writes: 1, outcome: "client/network-failure" });
});

test("retry false prevents replay when the offline event arrives late", async (t) => {
  for (const transport of [fetchTransport, batchFetchTransport]) {
    const result = await droppedResponse(t, transport, "late", { retry: false });
    assert.equal(result.writes, 1);
    assert.notEqual(result.outcome, "ok");
  }
});

test("offline before dispatch leaves the write unsent", async (t) => {
  setOnline(false);
  t.after(() => setOnline(true));
  for (const makeTransport of [fetchTransport, batchFetchTransport]) {
    let sent = 0;
    const increment = rpc.procedure().output(wire.number).mutation();
    const transport = makeTransport({
      url,
      fetch: async () => {
        sent++;
        throw new TypeError("offline");
      },
    });
    const client = createBrowserClient({ contract: rpc.contract({ increment }), transport });
    const result = await runtimeFor(t, client).mutation(client.increment).mutateAsync({});
    assert.equal(result.error?._tag, "client/offline");
    assert.equal(sent, 0);
  }
});

test("a declared failure retains its type and an unexpected throw stays private", async () => {
  const Missing = error({
    tag: "sample/absent",
    data: wire.object({ code: wire.string }),
    httpStatus: 404,
  });
  const item = server
    .procedure()
    .input(wire.boolean)
    .output(wire.string)
    .errors({ Missing })
    .query(({ input }) => {
      if (input) throw new Error("local diagnostic only");
      return err(Missing({ code: "gone" }));
    });
  const client = parity({ item });
  assert.ok(Missing.is((await client.item(false)).error));
  const failure = await client.item(true);
  assert.equal(failure.error._tag, "server/internal");
  assert.doesNotMatch(JSON.stringify(failure.error.toJSON()), /local diagnostic only/);
});

for (const transport of [fetchTransport, batchFetchTransport]) {
  test(
    transport.name + " must not replay a committed mutation when the offline event arrives late",
    async (t) => {
      const result = await droppedResponse(t, transport, "late");
      assert.deepEqual(result, { writes: 1, outcome: "client/network-failure" });
    },
  );
}

test("a late response to the same hook must not roll back a newer confirmed save", async (t) => {
  const User = defineModel("sample-user", {
    key: "id",
    shape: { id: wire.string, name: wire.string },
  });
  const view = User.all("shared detail and mutation shape");
  const holdA = Promise.withResolvers();
  const startedA = Promise.withResolvers();
  let name = "original";
  const me = server
    .procedure()
    .output(view)
    .query(() => ok({ id: "one", name }));
  const rename = server
    .procedure()
    .input(wire.string)
    .output(view)
    .mutation(async ({ input }) => {
      name = input;
      const snapshot = { id: "one", name };
      if (input === "A") {
        startedA.resolve();
        await holdA.promise;
      }
      return ok(snapshot);
    });
  const client = parity({ me, rename });
  const runtime = runtimeFor(t, client);
  await runtime.prefetch(client.me, {});
  const ref = createRef();
  function Consumer() {
    const mutation = useResultMutation(client.rename);
    useImperativeHandle(ref, () => mutation, [mutation]);
    return null;
  }
  let tree;
  await act(async () => {
    tree = create(createElement(ResultRpcProvider, { runtime }, createElement(Consumer)));
  });
  t.after(async () => {
    await act(async () => tree.unmount());
  });
  let first;
  await act(async () => {
    first = ref.current.mutateAsync("A").catch((e) => {
      if (!isCancelled(e)) throw e;
    });
    await startedA.promise;
    assert.equal(name, "A");
    await ref.current.mutateAsync("B");
  });
  await act(async () => {
    holdA.resolve();
    await first;
  });
  assert.equal(name, "B");
  assert.equal(ref.current.value?.name, name);
  assert.equal(runtime.cache.get(client.me, {}).name, name);
});

test("cancellation of A must not detach the observer from B", async (t) => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const save = server
    .procedure()
    .input(wire.string)
    .output(wire.string)
    .mutation(({ input }) => ok(input));
  const router = server.router({ save });
  const handle = localFetch(router);
  let n = 0;
  const transport = fetchTransport({
    url,
    fetch: async (address, init) => {
      if (++n === 1) {
        started.resolve();
        return new Promise((_, reject) =>
          init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }),
        );
      }
      await release.promise;
      return handle(address, init);
    },
  });
  const client = createFixtureClient({ router, transport });
  const m = runtimeFor(t, client).mutation(client.save);
  const stop = m.subscribe(() => {});
  t.after(stop);
  const first = m.mutateAsync("A").catch((e) => e);
  await started.promise;
  const second = m.mutateAsync("B");
  assert.ok(isCancelled(await first));
  const during = m.getCurrentState().state;
  release.resolve();
  assert.equal((await second).value, "B");
  assert.deepEqual([during, m.getCurrentState().state], ["pending", "success"]);
});

test("rendering the provider on the server must not leave global listeners", () => {
  // The server renderer and react-test-renderer should not share a context.
  const child = spawnSync(process.execPath, ["--input-type=module"], {
    encoding: "utf8",
    timeout: 5000,
    input: `
      import { createElement } from "react";
      import { renderToString } from "react-dom/server";
      import { focusManager, onlineManager } from "@tanstack/query-core";
      import { ResultRpcProvider } from "result-rpc/react";
      import { createParityClient } from "result-rpc/testing";
      import { serverRpc } from "result-rpc/server";
      import { wire, ok } from "result-rpc";
      const ping = serverRpc.procedure().output(wire.string).query(()=>ok("ok"));
      const client = createParityClient(serverRpc.router({ping}),{context:{}});
      const sizes = () => [focusManager.listeners.size,onlineManager.listeners.size];
      const before = sizes();
      for(let i=0;i<25;i++) renderToString(createElement(ResultRpcProvider,{client},"ok"));
      console.log(JSON.stringify({before, after:sizes()}));
    `,
  });
  assert.equal(child.status, 0, child.stderr);
  const { before, after } = JSON.parse(child.stdout);
  assert.deepEqual(after, before);
});

test(
  "per-request prefetch and dehydrate without explicit teardown",
  { skip: !global.gc },
  async (t) => {
    const value = server
      .procedure()
      .output(wire.number)
      .query(({ context }) => ok(context.i));
    const router = server.router({ value });
    const requests = [],
      controls = [];
    async function processRequest(i, clear) {
      const context = { i };
      (clear ? controls : requests).push(new WeakRef(context));
      const client = createServerClient(router, { context });
      const runtime = createQueryRuntime({ client });
      await runtime.prefetch(client.value, {});
      runtime.dehydrate();
      if (clear) runtime.clear();
    }
    for (let i = 0; i < 25; i++) {
      await processRequest(i, false);
      await processRequest(i, true);
    }
    for (let n = 0; n < 6; n++) {
      await tick();
      global.gc();
    }
    const retained = (refs) => refs.filter((ref) => ref.deref() !== undefined).length;
    const counts = { guide: retained(requests), withClear: retained(controls) };
    t.diagnostic(JSON.stringify(counts));
    assert.equal(counts.guide, counts.withClear);
  },
);

test("a provider discarded by initial Suspense must not retain listeners", async () => {
  const client = parity({
    ping: server
      .procedure()
      .output(wire.string)
      .query(() => ok("ok")),
  });
  const pending = Promise.withResolvers();
  let ready = false;
  function Page() {
    if (!ready) throw pending.promise;
    return "ready";
  }
  const before = listeners();
  let tree;
  await act(async () => {
    tree = create(
      createElement(
        Suspense,
        { fallback: "wait" },
        createElement(ResultRpcProvider, { client }, createElement(Page)),
      ),
    );
  });
  await act(async () => {
    ready = true;
    pending.resolve();
  });
  await act(async () => tree.unmount());
  await tick();
  assert.deepEqual(listeners(), before);
});

test("a declared error with a transforming data codec survives direct and HTTP calls", async () => {
  const revision = wire.codec({
    id: "numeric-revision-v1",
    wire: wire.string,
    encode: (n) => (typeof n === "number" ? success(String(n)) : failure("Expected a number")),
    decode: (s) => success(Number(s)),
  });
  const Conflict = error({
    tag: "sample/conflict",
    data: wire.object({ revision }),
    httpStatus: 409,
  });
  const instance = Conflict({ revision: 3 });
  assert.ok(Conflict.decode(instance.toJSON()).ok);
  const read = server
    .procedure()
    .output(wire.string)
    .errors({ Conflict })
    .query(() => err(instance));
  const router = server.router({ read });
  const direct = createServerClient(router, { context: {} });
  const http = createParityClient(router, { context: {} });
  const results = await Promise.all([direct.read(), http.read()]);
  assert.deepEqual(
    results.map((r) => r.error?._tag),
    [Conflict.tag, Conflict.tag],
  );
  for (const result of results) {
    assert.ok(Conflict.is(result.error));
    assert.equal(result.error.data.revision, "3");
  }
});

for (const source of ["contract", "implemented router"]) {
  test(`affects targets the right query despite identical codecs (${source})`, async (t) => {
    const first = rpc.procedure().input(wire.string).output(wire.number).query();
    const second = rpc.procedure().input(wire.string).output(wire.number).query();
    const bump = rpc.procedure().output(wire.number).affects(second).mutation();
    const contract = rpc.contract({ first, second, bump });
    const history = [];
    let revision = 1;
    const router = server.router({
      first: server.implement(first).handler(() => {
        history.push("first");
        return ok(123);
      }),
      second: server.implement(second).handler(() => {
        history.push("second");
        return ok(revision);
      }),
      bump: server.implement(bump).handler(() => ok(++revision)),
    });
    const transport = fetchTransport({ url, fetch: localFetch(router) });
    const client =
      source === "contract"
        ? createBrowserClient({ contract, transport })
        : createFixtureClient({ router, transport });
    const rt = runtimeFor(t, client);
    for (const proc of [client.first, client.second]) {
      await rt.prefetch(proc, "x");
      const observed = rt.observe(proc, "x", { staleTime: Infinity });
      t.after(observed.subscribe(() => {}));
    }
    assert.ok((await rt.mutation(client.bump).mutateAsync({})).isOk());
    await tick();
    assert.deepEqual(
      { history, cached: rt.cache.get(client.second, "x") },
      { history: ["first", "second", "second"], cached: revision },
    );
  });
}

test("undoing an optimistic insert restores an empty cache slot", (t) => {
  const client = parity({
    lookup: server
      .procedure()
      .output(wire.string)
      .query(() => ok("real")),
  });
  const { cache } = runtimeFor(t, client);
  const undo = cache.update(client.lookup, {}, () => "draft");
  assert.equal(cache.get(client.lookup, {}), "draft");
  undo();
  assert.equal(cache.get(client.lookup, {}), undefined);
});

test("undoing an optimistic change preserves a preexisting invalidation", async (t) => {
  const client = parity({
    lookup: server
      .procedure()
      .output(wire.string)
      .query(() => ok("old")),
  });
  const rt = runtimeFor(t, client);
  const isStale = () => {
    const observer = rt.observe(client.lookup, {}, { staleTime: Infinity });
    const state = observer.getCurrentState();
    observer.destroy();
    return state.isStale;
  };
  await rt.prefetch(client.lookup, {});
  await rt.cache.invalidate(client.lookup, {});
  assert.equal(isStale(), true);
  const undo = rt.cache.update(client.lookup, {}, () => "draft");
  undo();
  assert.equal(isStale(), true);
});

test("undo preserves the original freshness clock and never replaces a later server response", async (t) => {
  let name = "first";
  const client = parity({
    lookup: server
      .procedure()
      .output(wire.string)
      .query(() => ok(name)),
  });
  const rt = runtimeFor(t, client);
  await rt.prefetch(client.lookup, {});
  const live = rt.observe(client.lookup, {}, { staleTime: Infinity });
  t.after(live.subscribe(() => {}));
  const original = live.getCurrentState().updatedAt;
  await new Promise((resolve) => setTimeout(resolve, 5));
  rt.cache.update(client.lookup, {}, () => "draft")();
  assert.equal(live.getCurrentState().updatedAt, original);
  const undo = rt.cache.update(client.lookup, {}, () => "draft");
  name = "confirmed";
  await live.refetch();
  undo();
  assert.equal(live.getCurrentState().value, name);
});

test("undo of a formerly empty, observed slot restores pending state", (t) => {
  const client = parity({
    lookup: server
      .procedure()
      .output(wire.string)
      .query(() => ok("live")),
  });
  const rt = runtimeFor(t, client);
  const observer = rt.observe(client.lookup, {}, { enabled: false });
  t.after(observer.subscribe(() => {}));
  const undo = rt.cache.update(client.lookup, {}, () => "draft");
  assert.equal(observer.getCurrentState().value, "draft");
  undo();
  assert.equal(observer.getCurrentState().state, "pending");
  assert.equal(rt.cache.get(client.lookup, {}), undefined);
});

test("undoing an optimistic name change preserves a later confirmed activation", async (t) => {
  const User = defineModel("sample-rollback", {
    key: "id",
    shape: { id: wire.string, name: wire.string, active: wire.boolean },
  });
  const me = server
    .procedure()
    .output(User.all("read user"))
    .query(() => ok({ id: "u", name: "Ada", active: false }));
  const activate = server
    .procedure()
    .output(User.pick("id", "active"))
    .mutation(() => ok({ id: "u", active: true }));
  const client = parity({ me, activate });
  const rt = runtimeFor(t, client);
  await rt.prefetch(client.me, {});
  const undo = rt.cache.updateEntity(User, "u", () => ({ name: "Grace" }));
  await rt.mutation(client.activate).mutateAsync({});
  assert.equal(rt.cache.get(client.me, {}).active, true);
  undo();
  assert.deepEqual(rt.cache.get(client.me, {}), { id: "u", name: "Ada", active: true });
  const undoAgain = rt.cache.updateEntity(User, "u", () => ({ name: "draft" }));
  rt.cache.updateEntity(User, "u", () => ({ name: "newer" }));
  undoAgain();
  assert.equal(rt.cache.get(client.me, {}).name, "newer");
});

test("hydrate must reify a valid failed refetch before notifying a live observer", async (t) => {
  const Missing = error({ tag: "sample/missing", httpStatus: 404 });
  let missing = false;
  const item = server
    .procedure()
    .output(wire.string)
    .errors({ Missing })
    .query(() => (missing ? err(Missing()) : ok("old")));
  const client = parity({ item });
  const source = runtimeFor(t, client);
  const dest = runtimeFor(t, client);
  await source.prefetch(client.item, {});
  missing = true;
  await source.prefetch(client.item, {});
  const observer = dest.observe(client.item, {}, { enabled: false });
  t.after(observer.subscribe(() => {}));
  dest.hydrate(source.dehydrate());
  const state = observer.getCurrentState();
  assert.ok(Missing.is(state.error));
  assert.equal(state.previous, "old");
});

for (const paginated of [false, true]) {
  test(`a fresh hydrated failure survives subscription, then refetches on invalidation (paginated=${paginated})`, async (t) => {
    const Missing = error({ tag: "item/missing", httpStatus: 404 });
    const base = server.procedure().output(wire.string).errors({ Missing });
    let calls = 0;
    const fail = () => {
      calls++;
      return err(Missing());
    };
    const list = paginated
      ? server.implement(base.paginate({ cursor: wire.string })).handler(fail)
      : base.query(fail);
    const client = parity({ list });
    const source = runtimeFor(t, client);
    const dest = runtimeFor(t, client);
    await (paginated ? source.prefetchPaginated : source.prefetch)(client.list, {});
    dest.hydrate(source.dehydrate());
    const observer = (paginated ? dest.observePaginated : dest.observe)(
      client.list,
      {},
      { staleTime: 60_000 },
    );
    t.after(observer.subscribe(() => {}));
    await tick();
    assert.ok(Missing.is(observer.getCurrentState().error));
    assert.equal(calls, 1);
    await dest.cache.invalidateAll(client.list);
    assert.equal(calls, 2);
  });
}

test("a first failure can hydrate an already observed empty query", async (t) => {
  const Missing = error({ tag: "item/missing", httpStatus: 404 });
  const item = server
    .procedure()
    .output(wire.string)
    .errors({ Missing })
    .query(() => err(Missing()));
  const client = parity({ item });
  const source = runtimeFor(t, client);
  const dest = runtimeFor(t, client);
  const observer = dest.observe(client.item, {}, { enabled: false });
  t.after(observer.subscribe(() => {}));
  await source.prefetch(client.item, {});
  dest.hydrate(source.dehydrate());
  assert.ok(Missing.is(observer.getCurrentState().error));
});

test("an inconsistent snapshot cannot put a string into a numeric query", async (t) => {
  const title = server
    .procedure()
    .output(wire.string)
    .query(() => ok("text"));
  const count = server
    .procedure()
    .output(wire.number)
    .query(() => ok(9));
  const client = parity({ title, count });
  const source = runtimeFor(t, client);
  const dest = runtimeFor(t, client);
  await source.prefetch(client.title, {});
  const snapshot = source.dehydrate();
  const payload = parse(snapshot.payload);
  // Simulate a corrupted cache entry. Preserve the path but mismatch the lookup hash.
  payload.queries[0].queryHash = JSON.stringify(dest.cache.key(client.count, {}));
  try {
    dest.hydrate({ ...snapshot, payload: stringify(payload) });
  } catch (e) {
    if (!(e instanceof TypeError)) throw e;
  }
  assert.equal(dest.cache.get(client.count, {}), undefined);
});

test("oversized stream events produce a sequenced internal error and close the handler", async () => {
  let cleanups = 0,
    aborted = false;
  const feed = server
    .implement(server.procedure().output(wire.string).subscription())
    .stream(async function* ({ signal }) {
      try {
        yield ok("first");
        yield ok("x".repeat(1048576));
      } finally {
        cleanups++;
        aborted = signal.aborted;
      }
    });
  const results = [];
  const phases = [];
  const client = createParityClient(server.router({ feed }), {
    context: {},
    onInternalError: ({ phase }) => phases.push(phase),
  });
  for await (const result of client.feed()) results.push(result.error?._tag ?? "ok");
  await tick();
  assert.deepEqual(
    { results, cleanups, aborted },
    { results: ["ok", "server/internal"], cleanups: 1, aborted: true },
  );
  assert.deepEqual(phases, ["output"]);
});

test("unsubscribing a direct server stream does not call a missing close method", async (t) => {
  const feed = server
    .implement(server.procedure().output(wire.string).subscription())
    .stream(async function* () {
      yield ok("hello");
    });
  const client = createServerClient(server.router({ feed }), { context: {} });
  const observer = runtimeFor(t, client).subscription(client.feed, {});
  const stop = observer.subscribe(() => {});
  await tick();
  assert.equal(observer.getCurrentState().eventCount, 1);
  stop();
});

test("cancelling a live direct stream aborts a parked handler and runs its cleanup", async (t) => {
  const started = Promise.withResolvers();
  const finished = Promise.withResolvers();
  const feed = server
    .implement(server.procedure().output(wire.string).subscription())
    .stream(async function* ({ signal }) {
      try {
        yield ok("first");
        started.resolve();
        await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      } finally {
        finished.resolve(signal.aborted);
      }
    });
  const client = createServerClient(server.router({ feed }), { context: {} });
  const observer = runtimeFor(t, client).subscription(client.feed, {});
  const stop = observer.subscribe(() => {});
  await started.promise;
  stop();
  assert.equal(await finished.promise, true);
  assert.equal(observer.getCurrentState().connection, "closed");
});

test("a legitimate undefined query success works in the cache", async (t) => {
  const client = parity({
    empty: server
      .procedure()
      .output(wire.undefined)
      .query(() => ok(undefined)),
  });
  assert.ok((await client.empty()).isOk());
  const result = await runtimeFor(t, client).prefetch(client.empty, {});
  assert.ok(result.isOk());
  assert.equal(result.value, undefined);
  const dest = runtimeFor(t, client);
  const source = runtimeFor(t, client);
  await source.prefetch(client.empty, {});
  dest.hydrate(source.dehydrate());
  const state = dest.observe(client.empty, {}, { enabled: false }).getCurrentState();
  assert.equal(state.state, "success");
  assert.equal(state.value, undefined);
  assert.equal(dest.cache.get(client.empty, {}), undefined);
});

test("a nonempty typed array can be carried as declared error data", async () => {
  const bytes = wire.serializable((v) => v instanceof Uint8Array, { id: "sample-bytes" });
  const Sample = error({ tag: "sample/sample", data: wire.object({ bytes }) });
  const original = new Uint8Array([1, 2]);
  const instance = Sample({ bytes: original });
  original[0] = 42;
  assert.equal(instance.data.bytes[0], 1);
  assert.ok(Sample.decode(instance.toJSON()).ok);
  const read = server
    .procedure()
    .output(wire.string)
    .errors({ Sample })
    .query(() => err(instance));
  const result = await parity({ read }).read();
  assert.ok(Sample.is(result.error));
  assert.deepEqual(result.error.data.bytes, new Uint8Array([1, 2]));
});

test("dotted keys cannot alias nested paths in a contract or an executable router", () => {
  const leaf = rpc.procedure().output(wire.string).query();
  const handler = server.implement(leaf).handler(() => ok("text"));
  for (const factory of [rpc, server]) {
    assert.throws(() => factory.contract({ "team.count": leaf, team: { count: leaf } }), /segment/);
  }
  assert.throws(
    () => server.router({ "team.count": handler, team: { count: handler } }),
    /segment/,
  );
});

test("a reordered record reaches the same cached query", (t) => {
  const lookup = server
    .procedure()
    .input(wire.record(wire.number))
    .output(wire.string)
    .query(() => ok("real"));
  const client = parity({ lookup });
  const { cache } = runtimeFor(t, client);
  assert.deepEqual(
    cache.key(client.lookup, { a: 1, b: 2 }),
    cache.key(client.lookup, { b: 2, a: 1 }),
  );
});

test("reordering a record preserves the active subscription and paginated query", async (t) => {
  const input = wire.record(wire.number);
  const feed = server.procedure().input(input).output(wire.string).subscription();
  const page = server
    .procedure()
    .input(input)
    .output(wire.string)
    .paginate({ cursor: wire.string });
  let streams = 0;
  let pages = 0;
  const client = parity({
    feed: server.implement(feed).stream(async function* () {
      streams++;
      yield ok("hi");
    }),
    page: server.implement(page).handler(() => {
      pages++;
      return ok({ items: ["first"], nextCursor: null });
    }),
  });
  const runtime = runtimeFor(t, client);
  function Consumer({ filters }) {
    useResultSubscription(client.feed, filters);
    useResultPaginatedQuery(client.page, filters);
    return null;
  }
  const view = (filters) =>
    createElement(ResultRpcProvider, { runtime }, createElement(Consumer, { filters }));
  let tree;
  await act(async () => {
    tree = create(view({ a: 1, b: 2 }));
  });
  t.after(async () => {
    await act(async () => tree.unmount());
  });
  await act(async () => {
    tree.update(view({ b: 2, a: 1 }));
  });
  assert.deepEqual({ streams, pages }, { streams: 1, pages: 1 });
  await act(async () => {
    tree.update(view({ b: 3, a: 1 }));
  });
  assert.deepEqual({ streams, pages }, { streams: 2, pages: 2 });
});

test("cancelling the runtime's fire-and-forget mutate does not leave an unhandled rejection", () => {
  // Isolate the unhandled rejection so the main test process can finish its other cases.
  const child = spawnSync(
    process.execPath,
    ["--input-type=module", "--unhandled-rejections=strict"],
    {
      encoding: "utf8",
      timeout: 5000,
      input: `
      import { serverRpc } from "result-rpc/server";
      import { ok, wire } from "result-rpc";
      import { createQueryRuntime } from "result-rpc/query";
      import { cancelled } from "result-rpc/client";
      import { createFixtureClient } from "result-rpc/testing";
      const save=serverRpc.procedure().output(wire.string).mutation(()=>ok("ok"));
      const started=Promise.withResolvers();
      const transport={request: (_,{signal}) => new Promise((_,reject)=>{
        signal.addEventListener("abort",()=>reject(cancelled), {once:true});
        started.resolve();
      })};
      const client=createFixtureClient({router:serverRpc.router({save}),transport});
      const rt=createQueryRuntime({client});
      const mutation=rt.mutation(client.save);
      mutation.mutate({});
      await started.promise;
      mutation.cancel();
      await new Promise(resolve=>setImmediate(resolve));
      rt.clear();
    `,
    },
  );
  assert.equal(child.status, 0, child.stderr);
});

test("React streams each loaded section before its slower sibling settles", async (t) => {
  const gate = Promise.withResolvers();
  const started = [];
  const read = server
    .procedure()
    .input(wire.string)
    .output(wire.string)
    .query(async ({ input }) => {
      started.push(input);
      if (input === "stats") await gate.promise;
      return ok(input + " ready");
    });
  const router = server.router({ read });
  const client = createServerClient(router, { context: {} });
  const loader = runtimeFor(t, client);
  const browser = parity({ read });
  const reader = runtimeFor(t, browser);
  const stats = loader.load(client.read, "stats");
  const feed = loader.load(client.read, "feed");

  function Section({ name }) {
    const state = useResultQuery(browser.read, name, { staleTime: 60_000 });
    return createElement("div", null, state.value ?? "empty");
  }
  function Hydrate({ snapshot, name }) {
    return createElement(
      ResultRpcHydrationBoundary,
      { state: use(snapshot) },
      createElement(Section, { name }),
    );
  }
  const section = (name, task) =>
    createElement(
      Suspense,
      { fallback: "waiting for " + name },
      createElement(Hydrate, { snapshot: task.dehydrate(), name }),
    );
  const output = new PassThrough();
  const fast = Promise.withResolvers();
  let html = "";
  const done = Promise.withResolvers();
  output.setEncoding("utf8");
  output.on("data", (chunk) => {
    html += chunk;
    if (html.includes("feed ready")) fast.resolve();
  });
  output.on("end", done.resolve);
  output.on("error", done.reject);
  const stream = renderToPipeableStream(
    createElement(
      ResultRpcProvider,
      { runtime: reader },
      createElement("main", null, section("stats", stats), section("feed", feed)),
    ),
    {
      onShellReady() {
        stream.pipe(output);
      },
      onError(cause) {
        fast.reject(cause);
        done.reject(cause);
      },
    },
  );
  t.after(() => {
    gate.resolve();
    stream.abort();
  });
  await Promise.race([fast.promise, done.promise]);
  assert.match(html, /feed ready/);
  assert.match(html, /waiting for stats/);
  assert.doesNotMatch(html, /stats ready|empty/);
  gate.resolve();
  await done.promise;
  assert.match(html, /stats ready/);
  assert.deepEqual(started, ["stats", "feed"]);
});

test("one mutation refetches each active query once across touch, writes and affects", async (t) => {
  const User = defineModel("overlap-user", {
    key: "id",
    shape: { id: wire.string, name: wire.string },
  });
  const calls = [];
  const list = server
    .procedure()
    .input(wire.string)
    .output(wire.array(User.all("test fixture")))
    .query(({ input }) => {
      calls.push(input);
      return ok([
        { id: "a", name: "Ann" },
        { id: "b", name: "Ben" },
      ]);
    });
  const rename = server
    .procedure()
    .input(wire.string)
    .output(wire.boolean)
    .writes(User, (id) => id)
    .affects(list, () => "active")
    .affects(list)
    .mutation(({ touch }) => {
      touch(User, "a");
      touch(User, "b");
      return ok(true);
    });
  const router = server.router({ list, rename });
  const client = createFixtureClient({
    router,
    transport: fetchTransport({ url, fetch: localFetch(router) }),
  });
  const runtime = runtimeFor(t, client);
  await runtime.prefetch(client.list, "inactive");
  await runtime.prefetch(client.list, "active");
  const active = runtime.observe(client.list, "active", { staleTime: Infinity });
  const stop = active.subscribe(() => {});
  t.after(stop);
  assert.equal(
    (await runtime.mutation(client.rename).getCurrentState().mutateAsync("a")).isOk(),
    true,
  );
  await tick();
  assert.deepEqual(calls, ["inactive", "active", "active"]);
  const inactive = runtime.observe(client.list, "inactive", { staleTime: Infinity });
  const unsubscribe = inactive.subscribe(() => {});
  t.after(unsubscribe);
  await tick();
  assert.deepEqual(calls, ["inactive", "active", "active", "inactive"]);
});

test("a later confirmed field value owns the field even if the optimistic value matched", async (t) => {
  const User = defineModel("confirmed-save", {
    key: "id",
    shape: { id: wire.string, name: wire.string },
  });
  const me = server
    .procedure()
    .output(User.all("read user"))
    .query(() => ok({ id: "u", name: "Ada" }));
  const save = server
    .procedure()
    .output(User.all("confirm name"))
    .mutation(() => ok({ id: "u", name: "Grace" }));
  const client = parity({ me, save });
  const rt = runtimeFor(t, client);
  await rt.prefetch(client.me, {});
  const undo = rt.cache.updateEntity(User, "u", () => ({ name: "Grace" }));
  await rt.mutation(client.save).mutateAsync({});
  undo();
  assert.equal(rt.cache.get(client.me, {}).name, "Grace");
});

test("an explicit writes declaration refreshes fields absent from a returned projection", async (t) => {
  const User = defineModel("written-name", {
    key: "id",
    shape: { id: wire.string, name: wire.string, active: wire.boolean },
  });
  let name = "Ada";
  const me = server
    .procedure()
    .output(User.all("read user"))
    .query(() => ok({ id: "u", name, active: name !== "Ada" }));
  const save = server
    .procedure()
    .output(User.pick("id", "active"))
    .writes(User, () => "u")
    .mutation(() => {
      name = "Grace";
      return ok({ id: "u", active: true });
    });
  const client = parity({ me, save });
  const rt = runtimeFor(t, client);
  await rt.prefetch(client.me, {});
  const reader = rt.observe(client.me, {}, { staleTime: Infinity });
  t.after(reader.subscribe(() => {}));
  await rt.mutation(client.save).mutateAsync({});
  await tick();
  assert.deepEqual(rt.cache.get(client.me, {}), { id: "u", name: "Grace", active: true });
});

test("affects refreshes every path backed by a shared declaration", async (t) => {
  const read = rpc.procedure().output(wire.number).query();
  const bump = rpc.procedure().output(wire.number).affects(read).mutation();
  let revision = 1;
  const client = parity({
    a: server.implement(read).handler(() => ok(revision)),
    b: server.implement(read).handler(() => ok(revision)),
    bump: server.implement(bump).handler(() => ok(++revision)),
  });
  const rt = runtimeFor(t, client);
  for (const proc of [client.a, client.b]) {
    await rt.prefetch(proc, {});
    t.after(rt.observe(proc, {}, { staleTime: Infinity }).subscribe(() => {}));
  }
  await rt.mutation(client.bump).mutateAsync({});
  await tick();
  assert.deepEqual([rt.cache.get(client.a, {}), rt.cache.get(client.b, {})], [2, 2]);
});

test("an invalidated declared failure stays invalidated through a second hydration", async (t) => {
  const Missing = error({ tag: "again/missing", httpStatus: 404 });
  let calls = 0;
  const read = server
    .procedure()
    .output(wire.string)
    .errors({ Missing })
    .query(() => (++calls === 1 ? err(Missing()) : ok("found")));
  const client = parity({ read });
  const source = runtimeFor(t, client);
  const middle = runtimeFor(t, client);
  const target = runtimeFor(t, client);
  await source.prefetch(client.read, {});
  middle.hydrate(source.dehydrate());
  await middle.cache.invalidate(client.read, {});
  target.hydrate(middle.dehydrate());
  const reader = target.observe(client.read, {}, { staleTime: Infinity });
  t.after(reader.subscribe(() => {}));
  await tick();
  assert.equal(reader.getCurrentState().value, "found");
});

test("a direct mutation abort runs optimistic cancellation cleanup", async (t) => {
  const started = Promise.withResolvers();
  const save = server
    .procedure()
    .output(wire.string)
    .mutation(async ({ signal }) => {
      started.resolve();
      await delay(10_000, undefined, { signal });
      return ok("unreachable");
    });
  const client = createServerClient(server.router({ save }), { context: {} });
  let rolledBack = 0;
  const mutation = runtimeFor(t, client).mutation(client.save, {
    optimistic: () => "edit",
    onCancel: (_, context) => {
      assert.equal(context, "edit");
      rolledBack++;
    },
  });
  const saving = mutation.mutateAsync({});
  await started.promise;
  mutation.cancel();
  await assert.rejects(saving, isCancelled);
  assert.equal(rolledBack, 1);
});

test("breaking out of a direct subscription aborts its lifetime before cleanup", async () => {
  let aborted;
  const feed = server
    .implement(server.procedure().output(wire.string).subscription())
    .stream(async function* ({ signal }) {
      try {
        yield ok("first");
      } finally {
        aborted = signal.aborted;
      }
    });
  const client = createServerClient(server.router({ feed }), { context: {} });
  for await (const event of client.feed()) {
    assert.equal(event.value, "first");
    break;
  }
  assert.equal(aborted, true);
});

test("a mutation alone can resume a server-scheduled retry after losing focus", async (t) => {
  const Busy = error({
    tag: "save/busy",
    data: wire.object({ retryAfterMs: wire.number }),
    httpStatus: 503,
    retry: "after",
  });
  const first = Promise.withResolvers();
  let attempts = 0;
  const save = server
    .procedure()
    .output(wire.string)
    .errors({ Busy })
    .mutation(() => {
      if (++attempts > 1) return ok("saved");
      first.resolve();
      return err(Busy({ retryAfterMs: 1 }));
    });
  const client = parity({ save });
  const before = listeners();
  const mutation = runtimeFor(t, client).mutation(client.save);
  focusManager.setFocused(false);
  t.after(() => focusManager.setFocused(undefined));
  const pending = mutation.mutateAsync({});
  await first.promise;
  await delay(25);
  assert.equal(attempts, 1);
  focusManager.setFocused(true);
  assert.equal(
    (await Promise.race([pending, delay(1000, undefined, { ref: false })]))?.value,
    "saved",
  );
  assert.deepEqual(listeners(), before);
});

test("undo restores container fields after structural sharing", async (t) => {
  const User = defineModel("saved-tags", {
    key: "id",
    shape: {
      id: wire.string,
      tags: wire.array(wire.string),
      profile: wire.object({ name: wire.string }),
    },
  });
  const original = { id: "u", tags: ["old"], profile: { name: "Ada" } };
  const me = server
    .procedure()
    .output(User.all("read user"))
    .query(() => ok(original));
  const client = parity({ me });
  const rt = runtimeFor(t, client);
  await rt.prefetch(client.me, {});
  const undo = rt.cache.updateEntity(User, "u", () => ({
    tags: ["new"],
    profile: { name: "Bea" },
  }));
  undo();
  assert.deepEqual(rt.cache.get(client.me, {}), original);
});

test("pre-cancelled direct requests never enter mutation or subscription handlers", async () => {
  const called = [];
  const save = server
    .procedure()
    .output(wire.string)
    .mutation(() => {
      called.push("save");
      return ok("saved");
    });
  const feed = server
    .implement(server.procedure().output(wire.string).subscription())
    .stream(() => {
      called.push("feed");
      return (async function* () {
        yield ok("item");
      })();
    });
  const client = createServerClient(server.router({ save, feed }), { context: {} });
  const signal = AbortSignal.abort("caller left");
  await assert.rejects(client.save({}, { signal }), isCancelled);
  const events = client.feed({}, { signal })[Symbol.asyncIterator]();
  assert.equal((await events.next()).done, true);
  assert.deepEqual(called, []);
});
