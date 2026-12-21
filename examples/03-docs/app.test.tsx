import { expect, test } from "bun:test";
import {
  act,
  change,
  click,
  find,
  render,
  submit,
  type Rendered,
} from "../../tests/support/render.js";
import { createDocHandler } from "./server.js";
import { DocsApp, makeDocClient, signInReactions, ViewerShell, type DocClient } from "./ui.js";

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

let requests = 0;
const boot = async (session?: string) => {
  const handler = await createDocHandler();
  const client = makeDocClient(((input: string | URL | Request, init?: RequestInit) => {
    requests += 1;
    const request = new Request(input, init);
    if (session) request.headers.set("x-session", session);
    return handler(request);
  }) as typeof globalThis.fetch);
  signInReactions.count = 0;
  requests = 0;
  return client;
};

const mount = async (client: DocClient, docId: string) => {
  let renderer: Rendered | undefined;
  await act(async () => {
    renderer = render(<DocsApp client={client} docId={docId} />);
    await settle();
  });
  return renderer!;
};

test("03-docs: signed-in flow renders through every layer", async () => {
  const client = await boot("tok_1");
  const renderer = await mount(client, "doc_1");
  const html = renderer.html();
  expect(html).toContain("Welcome back, "); // SessionShell value
  expect(html).toContain("Roadmap"); // page query
  expect(html).toContain("Planned by "); // ViewerShell guarantee
  expect(html).toContain("Last activity: "); // rendered subscription
  expect(html).toContain("renamed");
  await act(async () => renderer.unmount());
});

test("03-docs: renaming a locked doc surfaces exactly DocLocked", async () => {
  const client = await boot("tok_1");
  const renderer = await mount(client, "doc_2");
  await act(async () => {
    change(find<HTMLInputElement>(renderer, 'input[name="title"]'), "Budget 2027");
    submit(find<HTMLFormElement>(renderer, "form"));
    await settle();
  });
  expect(renderer.html()).toContain("Locked by u_2");
  await act(async () => renderer.unmount());
});

test("03-docs: signed-out visitors see the public shell and the sign-in reaction", async () => {
  const client = await boot(undefined);
  const renderer = await mount(client, "doc_1");
  const html = renderer.html();
  expect(html).toContain("Welcome, guest"); // SessionShell provides null
  expect(html).toContain("signing in…"); // ViewerShell fallback
  expect(html).not.toContain("Planned by"); // authed subtree never rendered
  expect(signInReactions.count).toBe(1); // onError fired once
  await act(async () => renderer.unmount());
});

test("03-docs: a missing doc is the page's own failure branch", async () => {
  const client = await boot("tok_1");
  const renderer = await mount(client, "doc_404");
  const html = renderer.html();
  expect(html).toContain("does not exist.");
  expect(html).toContain("doc_404");
  expect(html).not.toContain("Loading doc…"); // terminal failure, not a spinner
  await act(async () => renderer.unmount());
});

test("03-docs: the subscription streams under the same union", async () => {
  const client = await boot("tok_1");
  const events: unknown[] = [];
  for await (const event of client.doc.events({ id: "doc_1" })) {
    events.push(event);
  }
  expect(events).toEqual([
    { status: "ok", value: { docId: "doc_1", kind: "renamed", at: new Date("2026-01-01") } },
  ]);
});

test("03-docs: the avatar patches the header by identity — zero refetches", async () => {
  const client = await boot("tok_1");
  const renderer = await mount(client, "doc_1");
  expect(renderer.html()).toContain("v1.png");
  const before = requests;

  await act(async () => {
    click(find(renderer, "button"));
    await settle();
  });

  // header (whoami) AND viewer (me) both show the new avatar...
  expect(renderer.html()).toContain("v2.png");
  // ...from exactly one request: the mutation. No query refetched.
  expect(requests).toBe(before + 1);
  await act(async () => renderer.unmount());
});

// -- compile-time: the narrowed unions are exactly what the prose claims -------------

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Assert<T extends true> = T;

declare const probeClient: DocClient;

// doc.byId resolves a dozen possible failures; the page sees one.
const probeDoc = () => ViewerShell.useQuery(probeClient.doc.byId, { id: "x" });
type DocQueryState = ReturnType<typeof probeDoc>;
type DocQueryError = Extract<DocQueryState, { state: "failure" }>["error"];
export type _DocQueryIsOnlyNotFound = Assert<Equal<DocQueryError["_tag"], "doc/not-found">>;

// doc.rename resolves fourteen possible failures; the form sees its three domain outcomes.
const probeRename = () => ViewerShell.useMutation(probeClient.doc.rename);
type RenameState = ReturnType<typeof probeRename>;
type RenameError = Extract<RenameState, { state: "failure" }>["error"];
export type _RenameIsExactlyDomain = Assert<
  Equal<RenameError["_tag"], "doc/not-found" | "doc/locked" | "doc/forbidden">
>;
void probeRename;
void probeDoc;

// cache.updateEntity receives an identity-bearing projection; non-key fields
// remain optional because a cached query may select only part of the model.
import { UserModel } from "./domain.js";
import type { QueryRuntime } from "../../src/react/index.js";
declare const probeRuntime: QueryRuntime;
const probeUpdate = () =>
  probeRuntime.cache.updateEntity(UserModel, "u_1", (user) => ({
    ...user,
    avatarUrl: "x", // typed: string
  }));
void probeUpdate;
