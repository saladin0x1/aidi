# Aïdi Engine Integration

This package connects the local Pi-derived engine to Aïdi's forensic domain. It owns custom tools, commands, lifecycle hooks, permission gates, context injection, tool-run recording, and structured result rendering.

It may depend on the local `@aidi/*` engine packages, `@aidi/core`, tool adapters, and reporting. Forensic invariants must also be enforced by the underlying adapters; engine hooks and interface confirmations are not security boundaries by themselves.
