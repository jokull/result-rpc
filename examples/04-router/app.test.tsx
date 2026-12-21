import { expect, test } from "bun:test";
import { act, click, find, render, type Rendered } from "../../tests/support/render.js";
import { createDocHandler } from "../03-docs/server.js";
import { makeDocClient } from "../03-docs/ui.js";
import { makeWorld, router, RouterApp } from "./app.js";

// These tests render outside a DOM. TanStack Router's scroll restoration runs
// in a passive effect and calls `scrollTo`, which does not exist here — the
// resulting ReferenceError escalates to the defect boundary and the assertion
// sees "Broken:" instead of the route. Latent on some machines and fatal on
// others, so the affordance is provided explicitly rather than left to luck.
if (typeof (globalThis as { scrollTo?: unknown }).scrollTo !== "function") {
  (globalThis as { scrollTo?: unknown }).scrollTo = () => undefined;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

const boot = async (session?: string) => {
  const handler = await createDocHandler();
  return makeDocClient(((input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    if (session) request.headers.set("x-session", session);
    return handler(request);
  }) as typeof globalThis.fetch);
};

const mountAt = async (client: Awaited<ReturnType<typeof boot>>, path: string) => {
  const world = makeWorld(client, path);
  await world.router.load();
  let renderer: Rendered | undefined;
  await act(async () => {
    renderer = render(<RouterApp world={world} />);
    await settle();
  });
  return { renderer: renderer!, world };
};

test("04-router: authed route renders the doc through the shell tree", async () => {
  const client = await boot("tok_1");
  const { renderer } = await mountAt(client, "/docs/doc_1");
  const html = renderer.html();
  expect(html).toContain("Hi ");
  expect(html).toContain("Jokull");
  expect(html).toContain("Roadmap");
  await act(async () => renderer.unmount());
});

test("04-router: a missing doc is owned by the route shell", async () => {
  const client = await boot("tok_1");
  const { renderer } = await mountAt(client, "/docs/doc_404");
  const html = renderer.html();
  expect(html).toContain("No doc named ");
  expect(html).toContain("doc_404");
  expect(html).toContain("Loading…");
  await act(async () => renderer.unmount());
});

test("04-router: signed-out visitors are redirected by the viewer shell", async () => {
  const client = await boot(undefined);
  const { renderer } = await mountAt(client, "/docs/doc_1");
  // ViewerShell.onError navigated the router away from the authed subtree.
  await act(async () => {
    await settle();
  });
  expect(router.state.location.pathname).toBe("/signed-out");
  // The un-redirected tree shows the public shell and the viewer fallback —
  // never the authed content:
  const html = renderer.html();
  expect(html).toContain("Hi guest");
  expect(html).not.toContain("Viewer:");
  await act(async () => renderer.unmount());

  // The redirect is a concurrent router transition this test does not flush, so
  // assert the destination with a fresh mount at the redirected location.
  const world = makeWorld(client, "/signed-out");
  await world.router.load();
  let redirected: Rendered | undefined;
  await act(async () => {
    redirected = render(<RouterApp world={world} />);
    await settle();
  });
  expect(redirected!.html()).toContain("You were signed out.");
  await act(async () => redirected!.unmount());
});

test("04-router: loaders warm the whole layer cascade before first paint", async () => {
  const client = await boot("tok_1");
  const world = makeWorld(client, "/docs/doc_1");
  await world.router.load(); // loaders prefetch whoami, me, and the doc
  let renderer: Rendered | undefined;
  await act(() => {
    renderer = render(<RouterApp world={world} />);
  });
  // No settle: the first committed paint already has session, viewer, and doc.
  const html = renderer!.html();
  expect(html).toContain("Jokull");
  expect(html).toContain("Roadmap");
  expect(html).not.toContain("starting…");
  expect(html).not.toContain("signing in…");
  expect(html).not.toContain("Loading…");
  await act(async () => renderer!.unmount());
});

test("04-router: renaming a locked doc shows exactly the domain error", async () => {
  const client = await boot("tok_1");
  const { renderer } = await mountAt(client, "/docs/doc_2");
  await act(async () => {
    click(find(renderer, "button"));
    await settle();
  });
  expect(renderer.html()).toContain("Locked by u_2");
  await act(async () => renderer.unmount());
});
