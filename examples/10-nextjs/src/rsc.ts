import "server-only";
import { cache, cacheSignal } from "react";
import { createQueryRuntime } from "result-rpc/query";
import { createServerClient } from "result-rpc/server";
import { createContext, router } from "./server";

// One direct client and cache per React server render. A navigation can
// abandon the render while some sections are still waiting for data.
export const getServerRuntime = cache(() => {
  const serverClient = createServerClient(router, { context: createContext() });
  const runtime = createQueryRuntime({ client: serverClient });
  cacheSignal()?.addEventListener("abort", runtime.clear, { once: true });
  return { runtime, serverClient };
});
