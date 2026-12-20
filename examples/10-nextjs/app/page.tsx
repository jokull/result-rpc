import { Suspense, type ReactNode } from "react";
import type { DehydratedQueryRuntime } from "result-rpc/query";
import { ResultRpcHydrationBoundary } from "result-rpc/react";
import { AddSpotForm, Feed, StatsBar } from "../src/components/feed";
import { FeedSkeleton, StatsSkeleton } from "../src/components/skeleton";
import { getServerRuntime } from "../src/rsc";

export const dynamic = "force-dynamic";

// Await inside the section. Only the settled snapshot crosses into the client.
async function Section({
  state,
  children,
}: {
  state: Promise<DehydratedQueryRuntime>;
  children: ReactNode;
}) {
  return <ResultRpcHydrationBoundary state={await state}>{children}</ResultRpcHydrationBoundary>;
}

export default function HomePage() {
  const { runtime, serverClient } = getServerRuntime();
  const feed = runtime.loadPaginated(serverClient.spots.feed, {});
  const stats = runtime.load(serverClient.stats.overview, {});

  return (
    <>
      <Suspense fallback={<StatsSkeleton />}>
        <Section state={stats.dehydrate()}>
          <StatsBar />
        </Section>
      </Suspense>
      <AddSpotForm />
      <Suspense fallback={<FeedSkeleton count={5} />}>
        <Section state={feed.dehydrate()}>
          <Feed />
        </Section>
      </Suspense>
    </>
  );
}
