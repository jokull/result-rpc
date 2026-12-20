---
"result-rpc": patch
---

A single mutation now refetches each matching active query once, even when several `touch()`, `.writes()` and `.affects()` declarations match the same list. Inactive queries wait for their next reader.
