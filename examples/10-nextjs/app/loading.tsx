// Route fallback. Once the page starts streaming, the feed and stats each own their fallback.
import { FeedSkeleton, StatsSkeleton } from "../src/components/skeleton";

export default function Loading() {
  return (
    <>
      <StatsSkeleton />
      <FeedSkeleton count={5} />
    </>
  );
}
