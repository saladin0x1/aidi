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

5. Boot the stock disk once, without a network, to finish its first-boot
   setup and add the user's shell (ADR 0017), and store the result as a second,
   *prepared* image that starts faster. This needs the VM helper (`npm run build:vmd`) and about a minute.

A prepared image's manifest names the stock disk it came from and the helper
that made it. Its hash identifies that one disk: preparing the same stock
image again gives a different hash, because a booted system writes times and
logs. The stock image is kept, and guests use the prepared one.

After an update that changes the preparation, run the same command again. It
makes a new prepared image from the stock one, without a network, and guests use
the newest. The old one stays until you delete its folder.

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
