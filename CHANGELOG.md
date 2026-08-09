# Changelog

## 0.1.0 — 2026-08-08

Initial release.

- File threads titled `KEY-1 · title` (the bb tasks-plugin shape) or bare
  `KEY-1` into a sidebar section named for the prefix, creating it on first
  use.
- Once-only filing: dragging a thread out of its section afterwards sticks.
- Catch-up sweep on server start; live filing on thread create, rename, and
  unarchive (debounced).
- Filed markers reconcile against live threads at startup; markers for
  deleted threads are cleaned up.
- `bb auto-sections sweep` and `bb auto-sections forget <thread-id>|--all`.
