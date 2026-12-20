---
"result-rpc": patch
---

A lost response could run a mutation twice if the browser went offline while the request was in flight. The fetch and batch transports now report `client/offline` only when they know they never sent the request. A network failure after dispatch leaves the outcome unknown. Check the server before retrying a non-idempotent write.

- Starting a second mutation on one observer keeps the new result and cache updates when the first call finishes late. Rolling back an optimistic update restores an empty slot and preserves later edits.
- Query keys for `wire.record` inputs ignore insertion order. `.affects()` targets the declared query even when another procedure uses the same codecs.
- Idle server runtimes and providers abandoned by Suspense release their listeners. Hydration checks cached values before notifying readers, preserves newer local data and respects `staleTime` for declared failures on mount.
- Queries can return `undefined`. Tagged errors support transforming codecs and typed arrays.
- Oversized subscription events now close the handler and report the failure in sequence. Closing a direct server subscription aborts the handler's signal. A direct call cancelled before dispatch skips the handler, and cancelling an in-flight mutation runs its `onCancel` cleanup.
