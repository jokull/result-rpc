/**
 * Dynamic segment: /spots/spot-07. Same per-request prefetch + hydration
 * boundary as the home page, scoped to one detail query.
 *
 * Next 16 makes `params` a Promise — await it before prefetching.
 */
import { ResultRpcHydrationBoundary } from "result-rpc/react";
import { SpotDetail } from "../../../src/components/spot-detail";
import { getServerRuntime } from "../../../src/rsc";

export const dynamic = "force-dynamic";

export default async function SpotPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { runtime, serverClient } = getServerRuntime();
  // An unknown ID hydrates as a declared spot/not-found failure. The
  // detail component renders the same error on the server and in the browser.
  const spot = runtime.load(serverClient.spots.byId, { id });

  return (
    <ResultRpcHydrationBoundary state={await spot.dehydrate()}>
      <SpotDetail id={id} />
    </ResultRpcHydrationBoundary>
  );
}
