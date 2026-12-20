---
"result-rpc": minor
---

Direct server clients can pass `{ lastEventId }` as the second argument to a resumable subscription. A query runtime reconnecting to the same handler now passes the last event ID just as it does over HTTP.
