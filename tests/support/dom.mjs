/**
 * A happy-dom document for React tests, without happy-dom's networking,
 * streams, or timers: server code under test (handlers, wire, transports)
 * keeps running on the runtime's own fetch primitives.
 *
 * Bun preloads it (bunfig.toml); the Node smoke scripts import it before
 * React. It must run before `react-dom` loads, which decides once whether a
 * DOM exists.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const KEEP = [
  "fetch",
  "Request",
  "Response",
  "Headers",
  "FormData",
  "Blob",
  "File",
  "URL",
  "URLSearchParams",
  "AbortController",
  "AbortSignal",
  "ReadableStream",
  "WritableStream",
  "TransformStream",
  "TextEncoder",
  "TextDecoder",
  "WebSocket",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "queueMicrotask",
  "structuredClone",
  "crypto",
  "performance",
];

const saved = KEEP.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);

GlobalRegistrator.register({ url: "http://localhost/" });

for (const [key, descriptor] of saved) {
  if (descriptor) Object.defineProperty(globalThis, key, descriptor);
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
