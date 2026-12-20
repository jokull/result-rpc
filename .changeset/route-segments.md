---
"result-rpc": minor
---

**Breaking:** Give each route a nonempty name without dots. Result-rpc joins route names with dots on the wire. Both `{ "posts.list": list }` and `{ posts: { list } }` used to register as `posts.list`, so one handler could replace the other. Use the nested form. Contracts and executable routers now reject ambiguous names at construction.
