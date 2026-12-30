# Third-party attribution

Aïdi includes original work and modifications copyright © 2026 Salah-Eddine El Ouali (saladin0x1).

Aïdi also contains modified portions of the Pi agent toolkit originally developed by Earendil Inc. Pi is copyright © 2026 Earendil Inc. and is used under the MIT License reproduced in `LICENSE`.

Upstream project: <https://github.com/earendil-works/pi>

Aïdi is an independent project. It is not an official Pi distribution and is not affiliated with or endorsed by Earendil Inc.

## EMBER2024

The Linux file classifier in `packages/tool-adapters/models/elf-malware/` was trained on EMBER2024 data. The text patterns and feature arithmetic in `packages/tool-adapters/runtime/score_elf.py` follow its `features.py`, rewritten for Python's standard library, and `packages/tool-adapters/test/fixtures/ember2024-mirai.json` and the `.ember.json` files in `examples/walk-the-trees/` are some of its records, shortened. EMBER2024 is by Robert J. Joyce and others and is used under the Apache License 2.0: <https://github.com/FutureComputing4AI/EMBER2024>

`third_party/ember2024` is a link (a git submodule) to that repository, pinned to the commit whose `features.py` the scorer follows. Aïdi does not run its code. The data and EMBER2024's own trained models are not in this repository.

## IDA MCP

`third_party/ida-mcp` is a link (a git submodule) to the official IDA MCP server of Hex-Rays SA, copyright © 2026 Hex-Rays SA, under the MIT License. None of its code is in this repository. IDA itself is a separate, commercial program: Aïdi contains neither IDA nor a licence for it. <https://github.com/HexRaysSA/ida-mcp>

## Fonts

Reports use Space Grotesk, copyright © 2020 The Space Grotesk Project Authors, and Space Mono, copyright © 2016 The Space Mono Project Authors, both under the SIL Open Font License 1.1 in `packages/reporting/fonts/OFL.txt`. The files hold the Latin characters only, converted from WOFF2 to TrueType. <https://github.com/floriankarsten/space-grotesk> <https://github.com/googlefonts/spacemono>
