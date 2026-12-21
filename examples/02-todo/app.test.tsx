import { expect, test } from "bun:test";
import { act, change, find, render, submit, type Rendered } from "../../tests/support/render.js";
import { createTodoHandler, memoryStore } from "./server.js";
import { BoundaryProvider, makeTodoClient, TodoApp, TodoList } from "./ui.js";
import { ResultRpcProvider } from "../../src/react/index.js";
import { createQueryRuntime } from "../../src/query/runtime.js";

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

const online = () => {
  const handler = createTodoHandler(memoryStore());
  return makeTodoClient(((input: string | URL | Request, init?: RequestInit) =>
    handler(new Request(input, init))) as typeof globalThis.fetch);
};

test("02-todo renders, adds, and surfaces domain errors through the catalog", async () => {
  const client = online();
  let renderer: Rendered | undefined;
  await act(async () => {
    renderer = render(<TodoApp client={client} />);
    await settle();
  });

  // add twice with the same title → second hits the catalog
  const form = find<HTMLFormElement>(renderer!, "form");
  for (const title of ["buy milk", "buy milk"]) {
    await act(async () => {
      change(find<HTMLInputElement>(renderer!, 'input[name="title"]'), title);
      submit(form);
      await settle();
    });
  }

  const rendered = renderer!.html();
  expect(rendered).toContain("buy milk");
  expect(rendered).toContain('"buy milk" already exists');
  await act(async () => renderer!.unmount());
});

test("02-todo pauses under the app shell when the network dies", async () => {
  const failingClient = makeTodoClient((() =>
    Promise.reject(new TypeError("fetch failed"))) as unknown as typeof globalThis.fetch);
  const runtime = createQueryRuntime({ client: failingClient });

  let renderer: Rendered | undefined;
  await act(async () => {
    renderer = render(
      <ResultRpcProvider runtime={runtime}>
        <BoundaryProvider>
          <TodoList client={failingClient} />
        </BoundaryProvider>
      </ResultRpcProvider>,
    );
    await settle();
  });
  // network failure is claimed by the app shell: still "Loading…", never a crash
  expect(renderer!.html()).toContain("Loading…");
  await act(async () => renderer!.unmount());
  runtime.clear();
});
