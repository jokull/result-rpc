// React lifecycle cases of the runtime smoke, against the built entry points.
// They render through react-dom on a happy-dom document, so they live apart
// from scripts/runtime-smoke.test.mjs: a DOM makes query-core treat the
// process as a browser, which changes the server-side cases there.
import "../tests/support/dom.mjs";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { act, createElement, createRef, Suspense, useImperativeHandle } from "react";
import { createRoot } from "react-dom/client";
import { focusManager, onlineManager, timeoutManager } from "@tanstack/query-core";
import { ok, wire, defineModel } from "result-rpc";
import { serverRpc as server } from "result-rpc/server";
import { isCancelled } from "result-rpc/client";
import { createQueryRuntime } from "result-rpc/query";
import {
  ResultRpcProvider,
  useResultMutation,
  useResultPaginatedQuery,
  useResultSubscription,
} from "result-rpc/react";
import { createParityClient } from "result-rpc/testing";

// With a DOM present query-core runs as a browser and schedules garbage
// collection timers for every query and mutation. Unref them so a finished
// run can exit, and close the happy-dom window once every test ran.
timeoutManager.setTimeoutProvider({
  setTimeout: (callback, delay) => setTimeout(callback, delay).unref(),
  clearTimeout,
  setInterval: (callback, delay) => setInterval(callback, delay).unref(),
  clearInterval,
});
after(() => globalThis.happyDOM.close());

/** Mounts into a fresh happy-dom container; callers wrap updates in `act`. */
const create = (element) => {
  const container = document.createElement("div");
  const root = createRoot(container);
  root.render(element);
  return {
    update: (next) => root.render(next),
    unmount: () => root.unmount(),
  };
};

const parity = (procedures) => createParityClient(server.router(procedures), { context: {} });
const runtimeFor = (t, client) => {
  const runtime = createQueryRuntime({ client });
  t.after(() => runtime.clear());
  return runtime;
};
const listeners = () => [focusManager.listeners.size, onlineManager.listeners.size];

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
