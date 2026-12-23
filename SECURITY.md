# Security

## Reporting a vulnerability

Use the repository's private security advisory channel for private reports (on GitHub:
Security → Advisories). If that is unavailable, open an issue that describes the impact
and reproduction at a high level; do not include credentials, private file contents, or
draft text.

## Security model in brief

- The plugin runs inside the local DeepSeek Harness Host and ships one Client module.
- The draft route `POST /api/speculative/draft` and the stats route
  `GET /api/speculative/stats` are registered through the Host connection and inherit its
  authentication.
- Speculative work is limited to `read`; `tools/pre-execute` rejects other tools and
  converts approval requests into denials inside the speculation context.
- Speculative calls omit the session log, so they never add events to a Session.
- Cached reads are keyed by session, tool definition fingerprint, normalized path,
  canonical arguments, and a SHA-256 of the file bytes.
- Draft text and file contents never appear in the audit file. Draft records and all
  caches are in memory only.

## Out of scope for V0.2

Writing tools, network prefetch, MCP/Skills warmup, transaction/rollback execution, and
process sandboxing are not implemented. See `README.md` and `docs/ARCHITECTURE.md` for
the exact boundaries.
