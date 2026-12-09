# Aïdi CLI

This application is the product composition root. It combines the local Pi-derived engine in `engine/aidi/` with Aïdi's integration layer, case storage, policy, toolsets, and terminal experience.

The CLI must explicitly select Aïdi's agent and session directories and must not inherit state from an existing Pi installation.

Domain models and forensic-tool logic belong in the root packages. This directory coordinates those components; it is not a general-purpose library or evidence store.
