// One direct client and query runtime per server render.
import { cache, cacheSignal } from "react";
import { createQueryRuntime } from "result-rpc/query";
import { createServerClient } from "result-rpc/server";
import { createContext, router } from "./server.js";

/** One runtime per request (React's per-request memo), dehydrated once per boundary. */
export const getServerRuntime = cache(() => {
  const serverClient = createServerClient(router, {
    context: createContext(),
  });
  const runtime = createQueryRuntime({ client: serverClient });
  cacheSignal()?.addEventListener("abort", runtime.clear, { once: true });
  return { runtime, serverClient };
});
