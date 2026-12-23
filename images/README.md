# Golden image recipes

A recipe records where a guest's base disk comes from and exactly which bytes
are accepted (ADR 0006, decisions 7 and 11). Images themselves are never
committed.

`aidi vm image bake <recipe>` turns a recipe into a golden image:

1. Take the publisher's file, by an approved download (`--allow-network`) or
   from a local copy (`--from <path>`).
2. Refuse it unless its size and SHA-256 equal the values pinned here.
3. Convert qcow2 to the raw disk Virtualization.framework needs.
4. Hash the raw disk, make it read-only, and store it with a provenance
   manifest under `~/.aidi/images/<sha256 of the raw disk>/`.

An image that is already baked is reused without network access. The network
step contacts only the host in the recipe's URL, over HTTPS, and follows no
redirect.

## Pinned hashes

`hashOrigin` says where a recipe's hash came from. Aïdi checks that a file is
the pinned one; it does not check publisher signatures, so a pin is only as
good as its stated origin.

`ubuntu-24.04` pins release 20251213 for x86_64. Ubuntu has retired that
release: its URL now redirects to an archive over plain HTTP, which a bake
refuses. Until the recipe moves to a current release, bake it from a local
copy with `--from`. It has no arm64 source yet.
