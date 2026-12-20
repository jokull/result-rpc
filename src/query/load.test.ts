import { expect, test } from "bun:test";
import { err, error, ok, wire } from "../index.js";
import { isCancelled } from "../client/transport.js";
import { createServerClient, serverRpc } from "../server/index.js";
import { createQueryRuntime } from "./runtime.js";

const Missing = error({ tag: "load/missing", data: wire.string, retry: "never" });

test("a loader starts siblings immediately and sends just the requested result", async () => {
  const slow = Promise.withResolvers<void>();
  const started: string[] = [];
  const read = serverRpc
    .procedure()
    .input(wire.string)
    .output(wire.string)
    .errors({ Missing })
    .query(async ({ input, errors }) => {
      started.push(input);
      if (input === "slow") await slow.promise;
      if (input === "missing") return err(errors.Missing(input));
      return ok(input);
    });
  const client = createServerClient(serverRpc.router({ read }), { context: {} });
  const server = createQueryRuntime({ client });
  const browser = createQueryRuntime({ client });
  try {
    await server.prefetch(client.read, "private");
    const first = server.load(client.read, "slow");
    const second = server.load(client.read, "missing");
    const duplicate = server.load(client.read, "slow");
    const missing = await second.result;
    expect(missing.isErr() && Missing.is(missing.error)).toBe(true);
    expect(started).toEqual(["private", "slow", "missing"]);
    const snapshot = await second.dehydrate();
    expect(snapshot.payload).not.toContain("private");
    browser.hydrate(snapshot);
    const reader = browser.observe(client.read, "missing", { staleTime: 60_000 });
    const stop = reader.subscribe(() => {});
    const state = reader.getCurrentState();
    expect(state.state === "failure" && Missing.is(state.error)).toBe(true);
    expect(browser.cache.get(client.read, "private")).toBeUndefined();
    slow.resolve();
    expect((await first.result).unwrap()).toBe("slow");
    const slowState = await duplicate.dehydrate();
    expect(slowState.payload).not.toContain("missing");
    expect(slowState.payload).not.toContain("private");
    browser.hydrate(slowState);
    expect(browser.cache.get(client.read, "slow")).toBe("slow");
    expect(started).toHaveLength(3);
    stop();
    reader.destroy();
  } finally {
    slow.resolve();
    server.clear();
    browser.clear();
  }
});

test("clearing a request aborts its pending reads without cancelling a new load", async () => {
  const started = Promise.withResolvers<void>();
  let aborted = false;
  let calls = 0;
  const read = serverRpc
    .procedure()
    .output(wire.string)
    .query(async ({ signal }) => {
      if (++calls === 1) {
        await new Promise<void>((resolve) => {
          signal?.addEventListener(
            "abort",
            () => {
              aborted = true;
              resolve();
            },
            { once: true },
          );
          started.resolve();
        });
        return ok("old");
      }
      return ok("new");
    });
  const client = createServerClient(serverRpc.router({ read }), { context: {} });
  const runtime = createQueryRuntime({ client });
  const old = runtime.load(client.read, {});
  await started.promise;
  runtime.clear();
  const next = runtime.load(client.read, {});
  expect(await old.result.catch(isCancelled)).toBe(true);
  expect(aborted).toBe(true);
  expect((await next.result).unwrap()).toBe("new");
  expect(runtime.cache.get(client.read, {})).toBe("new");
  runtime.clear();
});

test("a paginated load captures the cursor at settlement, even after the cache is cleared", async () => {
  const calls: (number | null)[] = [];
  const list = serverRpc
    .procedure()
    .input(wire.string)
    .output(wire.string)
    .paginate({ cursor: wire.number }, ({ input }) => {
      calls.push(input.cursor);
      return ok({
        items: [input.list + String(input.cursor ?? 1)],
        nextCursor: input.cursor === null ? 2 : null,
      });
    });
  const client = createServerClient(serverRpc.router({ list }), { context: {} });
  const server = createQueryRuntime({ client });
  const page = server.loadPaginated(client.list, "page");
  expect((await page.result).unwrap()).toEqual(["page1"]);
  server.clear();
  const browser = createQueryRuntime({ client });
  browser.hydrate(await page.dehydrate());
  const observer = browser.observePaginated(client.list, "page", { staleTime: Infinity });
  const stop = observer.subscribe(() => {});
  expect(observer.getCurrentState().rows).toEqual(["page1"]);
  const next = await observer.fetchNext();
  expect(next.rows).toEqual(["page1", "page2"]);
  expect(calls).toEqual([null, 2]);
  stop();
  observer.destroy();
  browser.clear();
});

test("a departing reader cannot cancel a loader waiting for the same query", async () => {
  const gate = Promise.withResolvers<void>();
  let aborted = false;
  const read = serverRpc
    .procedure()
    .output(wire.string)
    .query(async ({ signal }) => {
      signal.addEventListener(
        "abort",
        () => {
          aborted = true;
        },
        { once: true },
      );
      await gate.promise;
      return ok("loaded");
    });
  const client = createServerClient(serverRpc.router({ read }), { context: {} });
  const server = createQueryRuntime({ client });
  try {
    const load = server.load(client.read, {});
    const reader = server.observe(client.read, {});
    const unsubscribe = reader.subscribe(() => {});
    unsubscribe();
    gate.resolve();
    expect((await load.result).unwrap()).toBe("loaded");
    expect(aborted).toBe(false);
  } finally {
    gate.resolve();
    server.clear();
  }
});
