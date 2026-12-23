# VM control and guest isolation on macOS

> Research note for Aïdi. Last reviewed 2026-12-10.
>
> Scope: how a macOS host can create, control, isolate, and observe disposable
> analysis guests, reproducibly on any recent Mac. Covers Apple's
> Virtualization.framework (VZ), QEMU, guest control channels, warm pools,
> memory acquisition, network isolation, signing, and host confinement.
>
> Method: five parallel web research passes over primary sources (Apple
> documentation and WWDC material, Apple forum staff answers, project source
> code, maintainers), plus read-only inspection of one Intel Mac
> (MacBookPro16,2, macOS 15.7.7, Command Line Tools SDK 15.5). Nothing was
> downloaded or installed for this note and no guest was booted. One earlier
> probe was built from source and ad-hoc signed to test configuration
> validation; it started no real guest.

Source tags: **[Apple]** Apple documentation or WWDC, **[DTS]** Apple staff on
the developer forums, **[src]** source code, **[maint]** a project maintainer
or vendor engineering post, **[3p]** an unverified blog, forum, or press piece,
**[local]** observed on the Mac above, **[inference]** reasoning, not a source.

## Executive conclusion

Aïdi can be a three-part system on the Mac: the harness (agent and policy), a
small Swift helper (`aidi-vmd`) that is the only program touching
Virtualization.framework, and disposable guests where all analysis and every
detonation happens. The helper is free to build and sign on every Mac. Apple
runs each VM in its own sandboxed system service, so the helper's job is to
wire in as little as possible and to treat everything coming back as hostile.

The platform splits sharply. Intel Macs end at macOS 26 and lack VZ
save/restore, macOS guests, and Rosetta; Apple silicon on macOS 27 gains disk
overlay stacks and a documented host-side mapping of guest RAM. Two gaps need
a second engine (QEMU): most Windows malware, and memory images, until the
macOS 27 path is proven. Network isolation works best with a file-handle
"cable" that gives the Mac no address on the lab network, a host relay that
writes the authoritative packet capture, and a Linux appliance VM running OVS
and fake internet services. Hostile data (packet captures, disk images,
collector output) is parsed only inside analysis VMs, never on the host.

## 1. Platform matrix

| Capability | Intel Mac | Apple silicon | Source |
| --- | --- | --- | --- |
| Last supported macOS | 26 | current | [3p, press; Apple compatibility lists] |
| VZ Linux guests | x86_64 | arm64 (x86_64 binaries via Rosetta, x86_64 kernels not bootable) | [Apple] |
| VZ macOS guests | no | yes, at most 2 concurrent | [Apple], [local: `#if defined(__arm64__)` in SDK 15.5] |
| VZ save/restore (macOS 14+) | not compiled for x86_64 | yes, save file encrypted to same Mac and user | [local], [Apple WWDC23] |
| Rosetta for Linux | no | yes, delivered as a virtio-fs share | [local], [Apple] |
| Nested virtualization (macOS 15) | no | M3 and later | [Apple] |
| DiskImageKit overlays (macOS 27) | no | yes | [Apple WWDC26] |
| Guest RAM mapping, `VZCustomVirtioDevice.guestMemoryMapping` (macOS 27) | no | documented, untested for forensics | [Apple] |
| vmnet custom networks (macOS 26) | untested on Intel | yes | [Apple], [3p] |
| QEMU with HVF | x86_64 guests fast | arm64 guests fast; x86_64 guests via slow TCG | [src], [maint] |

Minimum practical macOS for the helper: 13 (EFI boot loader) [Apple].

## 2. Engines: VZ first, QEMU second

**VZ** is high-level and safe by construction: the VM runs in
`com.apple.Virtualization.VirtualMachine.xpc`, one instance per VM, which holds
the Hypervisor entitlements, sets up its own sandbox, and contains the device
emulation [local, inspected binary and entitlements; 3p Eclectic Light]. A
guest escape through device emulation lands in Apple's sandboxed service, not
in Aïdi's helper. DTS: what the host shares is the host's decision, and a
bypass "would be Apple's bug" [DTS]. No Virtualization.framework CVEs were
found for 2020 to 2026 in NVD keyword searches; absence of results is not
proof [inference].

**QEMU** fills three gaps VZ cannot: x86 Windows guests, memory images through
`dump-guest-memory`, and configurable hardware identity (SMBIOS) for evasive
samples [src, QEMU docs]. Its device emulation runs in a normal user process
on the host, so Aïdi must confine that process itself [inference]. QEMU 11.0.0
is already installed on the inspected Mac through Homebrew [local].

## 3. The helper and its trust boundary

- Build on each Mac: `swiftc` from the Command Line Tools (the CLT SDK
  contains Virtualization.framework headers and module map [local]), then
  `codesign -f -s - --entitlements` with `com.apple.security.virtualization`
  only. This works without a paid developer account on Intel [local, verified
  by the earlier probe] and on Apple silicon [src: Lima, vfkit Makefiles;
  maint: Code-Hex/vz]. Without the entitlement VZ refuses with
  `VZErrorDomain Code=2` [local].
- Re-linking drops the signature and entitlements, so signing runs after every
  build. A locally built binary carries no quarantine flag; a browser-
  downloaded ad-hoc binary is blocked by Gatekeeper [Apple]. Distributing
  prebuilt binaries would require Developer ID, the hardened runtime, and
  notarization [Apple].
- Never request `com.apple.vm.networking`: it is restricted to approved
  virtualization developers and needs a provisioning profile [Apple, DTS].
- Swift Package Manager works with the CLT but applies no entitlements
  [src: Tart]. SDK version decides which APIs compile: 13 for EFI and MTU,
  14 for save/restore, 15 for nested virtualization, 26 for vmnet custom
  networks [Apple Xcode support table].
- Confining the helper: `sandbox-exec` works with VZ given `mach-lookup` of
  `com.apple.Virtualization.VirtualMachine`, `mach-task-name`, sandbox
  extensions, and the VM directory; denials appear only in the unified log
  [3p, May 2026 write-up on Lima]. App Sandbox also works (UTM ships sandboxed
  builds, signed and ad-hoc [src]), best launched from launchd [DTS]; ad-hoc
  builds trigger container access prompts because the container is tied to
  the signature from macOS 14 [Apple, forum].

## 4. Controlling a guest and getting data out

- **Control channel.** `VZVirtioSocketDevice` (macOS 11, Intel and Apple
  silicon) [Apple]. The host is CID 2, every guest CID 3; the host cannot
  open `AF_VSOCK` sockets itself and must go through the framework [DTS].
  Lima's host dials a guest agent on vsock port 2222; Tart's
  `tart-guest-agent` serves gRPC on guest port 8080 and rejects connections
  from inside the guest [src]. vfkit exposes vsock ports as Unix sockets
  [maint].
- **Agent hijacking is real.** CVE-2026-53657: any user inside a Lima guest
  could reach the guest-agent socket [NVD, as retrieved by the research pass].
  For malware analysis, a root-level sample can kill or impersonate any guest
  agent [inference].
- **Serial.** `VZVirtioConsoleDeviceSerialPortConfiguration` (macOS 11);
  `VZFileSerialPortAttachment` gives a one-way log [Apple].
- **No shared folders.** `VZSharedDirectory` (macOS 12) documents no symlink
  behaviour [Apple]. Recent virtio-fs escapes elsewhere: CVE-2026-77179
  (Docker Sandboxes on macOS, guest-planted symlink, host file read and
  write) and CVE-2026-47243 (Kata Containers, raw FUSE requests from guest
  root to the host file server, host root); CVE-2023-32684 (Lima, backing
  file path) [NVD, as retrieved]. Rosetta for Linux is itself a virtio-fs
  share [Apple], so it adds the same surface [inference].
- **Transfer pattern.** Length-prefixed streams over vsock with size caps and
  timeouts, SHA-256 computed on the host while writing into the case
  workspace [inference, consistent with AGENTS.md].

### Velociraptor as a model

- Velociraptor's client keeps an HTTPS (or, since 0.72, WebSocket) connection
  to a server, with messages encrypted inside TLS and the server pinned by an
  embedded CA. No vsock or Unix-socket transport was found [docs].
- Artifacts are YAML definitions (parameters, preconditions, VQL sources,
  declared external tools); collections run one artifact on one client, hunts
  fan out [docs]. Built-in Linux and macOS artifacts cover process lists,
  persistence, netstat, timelines, YARA, and hash hunting [src].
- The offline collector embeds configuration and artifacts, needs no server,
  and writes a ZIP with results, uploads, logs, and metadata; the container
  hash is computed inside the endpoint [docs], so Aïdi must recompute it.
- Velociraptor's own security model: "we can never fully trust what the
  client is telling us"; treat client data "as signals, not facts" [docs].
  Licence: AGPL-3.0 [src].
- Trust ranking for a detonated guest [inference, informed by Garfinkel and
  Rosenblum (NDSS 2003) and DKSM (2010)]: pre-detonation baseline, then
  host-made records (lifecycle, vsock traffic, arrival hashes), then an
  outside-in disk diff in a separate analysis guest, then hypervisor-side
  memory, and last any in-guest agent output after detonation.

## 5. Fresh machines: clones, warm pools, and uniqueness

- **Disks.** RAW or ASIF (ASIF creation needs macOS 26) [Apple, 3p]. On
  macOS 12 to 26, revert means an APFS clone of a clean base disk per run
  (Tart uses `FileManager.copyItem` with copy-on-write [src]); clones only
  work within one volume. On macOS 27 (Apple silicon), DiskImageKit stacks a
  read-only base with ASIF overlays; UTM's disposable mode deletes the overlay
  on stop [Apple, src].
- **Industry patterns.** Firecracker restores snapshots lazily and calls
  resuming one snapshot many times insecure without uniqueness measures;
  VMGenID lets Linux 5.18+ reseed its kernel RNG, but application RNG state
  stays duplicated; clocks resume at snapshot time; open vsock connections
  close on resume [docs]. Lambda SnapStart reseeds and asks for post-restore
  hooks [docs]. CAPE reverts one running snapshot per analysis [docs]. Tart
  clones and boots per job [src]. Reported times range from hundreds of
  milliseconds (Fly, E2B) to 20 to 30 seconds for a macOS guest cold boot
  [docs, 3p].
- **VZ restore** takes "a few seconds", scaling with guest RAM [DTS]; one user
  measured 3.4 s for 1.28 GB [3p]. No VMGenID-like device was found in VZ's
  documentation [inference from absence].
- **Uniqueness risks** when many guests restore from one save file: duplicate
  RNG state, `machine-id`, `boot_id`, `random-seed`, keys, MAC addresses, and
  a stale clock [docs, inference]. Mitigations: strip identifiers and host
  keys from the golden image, attach a virtio entropy device, push host
  entropy over vsock after restore (`RNDADDENTROPY`, `RNDRESEEDCRNG`),
  regenerate identifiers, set the clock and record the measured offset, and
  use a fresh `VZGenericMachineIdentifier` per clone [docs, inference].
- **Strategy.** Clone-and-boot everywhere by default. On Intel, "warm" can
  only mean guests booted ahead of time (RAM cost per idle guest). On Apple
  silicon, restore-from-save becomes the fast path only after tests confirm
  concurrent restores, post-restore vsock, and reseeding.

## 6. Memory acquisition

- **VZ, macOS 11 to 26:** no public API reads guest memory [Apple updates
  pages]. Save files are hardware-encrypted: "No other Mac or user account
  can read another's save file" [Apple WWDC23]. The memory balloon only
  resizes memory [Apple]; inflating it before acquisition releases pages
  [inference].
- **VZ, macOS 27 (Apple silicon):**
  `VZCustomVirtioDevice.guestMemoryMapping(atPhysicalAddress:length:)` returns
  a `VZGuestMemoryMapping` with read and write access to guest DRAM, valid
  until reboot or shutdown [Apple]. WWDC26 presents custom Virtio as a
  device channel, not a dump facility [Apple]. Open questions: macOS guests,
  whether a guest driver is needed, reading while paused, discovering the RAM
  layout. Because the mapping is writable, an acquirer must never write
  through it [inference].
- **Private GDB stub** (`_VZGDBDebugStubConfiguration`): needs
  `com.apple.private.virtualization`; every working setup disables SIP and
  AMFI [maint: Code-Hex wiki, vphone-cli]. The class is present on the
  inspected Mac [local]. Rejected: it would weaken the controller host.
- **QEMU:** `dump-guest-memory` writes ELF, kdump, or win-dmp (win-dmp only
  when the guest published a Windows dump header). The dump stops the VM and
  copies RAM from host pointers with no accelerator-specific path, so speed
  depends on RAM size and disk, not on HVF versus TCG [src, dump.c].
  `paging=true` is x86 only and trusts guest page tables [src].
- **Analysis tooling gap:** Volatility 3 has ELF, LiME, AVML, and QEMU layers
  (the QEMU suspend layer is x86 PC only); AArch64 support (PR #1088) is still
  unmerged; v2.28.2 deprecates macOS analysis [src, maint]. In-guest
  acquisition (LiME, AVML) is only as trustworthy as the guest kernel.
- **Existing tools:** CAPE uses libvirt or VirtualBox core dumps on Linux
  hosts; no macOS-host memory machinery was found; UTM has no dump UI [src].

## 7. Network isolation

- **File-handle cable.** `VZFileHandleNetworkDeviceAttachment` (macOS 11, no
  architecture restriction) needs a connected `SOCK_DGRAM` socket and no
  restricted entitlement; one Ethernet frame per datagram [Apple, DTS, src].
  It validated with an ad-hoc signed binary on the inspected Intel Mac
  [local]. `maximumTransmissionUnit` (macOS 13): 1500 to 65535 [Apple].
- **Buffers.** Apple asks for `SO_RCVBUF` at least 2x (4x recommended)
  `SO_SNDBUF`; Lima and vfkit use 1 MiB and 4 MiB [Apple, src]. Local
  defaults: `net.local.dgram.maxdgram=2048`, `recvspace=4096`,
  `kern.ipc.maxsockbuf=8 MiB` [local], so unmodified sockets hold about two
  frames. Full buffers return `ENOBUFS` with no blocking wait; Lima, gvproxy,
  and libkrun all retry [src, maint].
- **Throughput** reports are Apple silicon only: about 2 Gbit/s for
  gvproxy with vfkit [maint]; vmnet on macOS 26 claimed 2 to 9 times faster
  [maint]. A malware lab needs little of this [inference]. Intel is unmeasured.
- **The host is always on a vmnet network.** macOS 26 custom networks
  (`VZVmnetNetworkDeviceAttachment`) offer shared and host-only modes with
  NAT, DHCP, DNS proxy, and RA switches, but host mode allows communication
  with the host and the isolation flag only blocks VM-to-VM traffic [Apple,
  src QEMU, maint]. The cable gives the host only an opaque Unix socket.
- **gvproxy** terminates guest TCP in a host process and egresses through
  host sockets, with no built-in egress-off switch [src]; it would parse
  hostile traffic on the host.
- **OVS in an appliance VM.** OVS adds port mirroring, OpenFlow allowlists
  with per-flow counters, conntrack zones, MAC pinning, and per-run flow sets
  [maint, OVS docs]. Cost: two daemons and a kernel module, about 5 MiB of
  packages on Alpine 3.25 (OVS 4.0.0); Alpine `linux-virt` builds
  `CONFIG_OPENVSWITCH=m` [src]. A Linux bridge with nftables (bridge
  conntrack since 5.3) and `tc mirred` covers the same ground more simply;
  CAPE runs on plain iptables [maint, src].
- **Fake internet.** INetSim, FakeNet-NG (Linux MultiHost gateway mode, pcap
  dumping), fakedns, PolarProxy and mitmproxy for TLS (both need a CA in the
  guest) [maint]. CAPE modes: none, drop, inetsim (DNAT every SYN to INetSim,
  then drop), internet, vpn, tor; its rooter adds and removes rules
  imperatively, so a crash can leave rules behind [src].
- **Capture integrity.** A host relay sees exactly the frames that left the
  guest and survives a compromised appliance; writing pcap needs no
  dissection [inference]. Dissectors are attack surface: Wireshark
  advisories wnpa-sec-2026-135 to 149, Zeek CVE-2026-60108 and -60109
  [maint, NVD]. tcpdump `-w` never invokes decoders [Red Hat].

## 8. Guest coverage and evasion

- **Windows** is not supported on VZ. Community work in 2026 boots Windows 11
  ARM using a private PMU switch, a custom framebuffer driver, test-signed
  drivers, and a Setup bypass, with no TPM [src, 3p]. Windows on Arm's Prism
  emulation runs user-mode x86 and x64 only, not drivers [Microsoft docs].
  Most Windows malware therefore needs QEMU [inference].
- **macOS guests:** Apple silicon only, two concurrent at most
  (`virtualMachineLimitExceeded`) [Apple]; macOS 27 adds
  `VZMacGuestProvisioningOptions` for first-boot users and SSH [Apple].
- **Detection.** VZ Linux guests report SMBIOS vendor "Apple Inc." and
  product "Apple Virtualization Generic Platform" [src]; the platform
  configuration exposes no SMBIOS, ACPI, or CPUID controls [Apple]. macOS
  guests report `hw.model` VirtualMac2,1 [3p]. QEMU's `-smbios` is fully
  configurable [QEMU docs]. Evasive samples may behave differently in VZ.

## 9. Confining the harness itself

- `sandbox-exec` is marked deprecated in its manual page and still ships
  [local]; reported working on macOS 26.6 and 26.7 [3p]. DTS: the profile
  language "has never been documented for third-party use", and sandbox-exec
  is not supported for this use "regardless of macOS version" [DTS].
- In use today: Codex CLI ("for the foreseeable future"), Anthropic
  sandbox-runtime, Bazel (sandbox-exec); Chromium and Nix
  (`sandbox_init_with_parameters`) [maint, src].
- Apple's supported options are Endpoint Security, App Sandbox, and
  Virtualization [DTS]. macOS 27's `es_new_descendants_client` needs the
  restricted Endpoint Security entitlement [Apple].
- Apple's `container` and Containerization run each container in its own
  lightweight VZ VM; Apple silicon and macOS 26 only [src]. A reference
  design, not usable on Intel.

## 10. Live VM panel in the terminal UI

The engine's extension API already supports what a VM panel needs [local,
`engine/aidi/packages/forensic-agent/src/core/extensions/types.ts` and
`packages/tui/src/tui.ts`]: `setWidget` above or below the editor (string
lines or a live component), overlays anchored to an edge with a percentage
width that can be `nonCapturing` and hidden, shown, or focused on demand,
`setStatus` for a footer summary, `registerShortcut`, and commands. A panel
belonged in `packages/pi-extension` when this was written; ADR 0010 later made
it part of the engine.

## Contradictions and corrections

1. An earlier assumption that VZ has no public memory read is true only up to
   macOS 26; macOS 27 adds guest memory mapping [Apple].
2. An earlier assumption that QEMU dumps are slow under TCG is wrong: the dump
   path is accelerator-independent [src].
3. Socket buffer guidance: Apple asks for a 2x to 4x receive-to-send ratio; a
   vmnet-helper maintainer argues the send buffer on Unix datagram sockets
   only caps datagram size [Apple, maint].
4. vmnet entitlement: Apple's overview says sandboxed processes need
   `com.apple.vm.networking`; maintainers report the VZ-native attachment
   needs neither entitlement nor root [Apple, maint].
5. A reported three-NIC limit per VM is forum-only; Apple publishes no number
   and says to rely on `validate()` [3p, Apple].
6. Windows on VZ: a Tart maintainer says it is impossible without new devices
   or drivers; 2026 community work boots it through private switches [maint,
   src].
7. Firecracker calls many clones from one snapshot insecure, yet Lambda, E2B,
   and CodeSandbox do it in production with VMGenID and library fixes [docs].
8. Velociraptor's overview names Windows and Linux; its downloads include
   macOS [docs].
9. Discarded as unreliable: a blog claiming "zero-click" VZ escapes that cites
   a non-existent domain.

## Not verified

- Booting a real guest, cable throughput, and frame loss on Intel (the boot
  test was stopped: research only).
- Anything on Apple silicon, including concurrent restores from one save
  file, vsock after restore, and reseeding.
- macOS 27 guest memory mapping as a forensic acquisition path.
- Whether VZ drops frames silently when the host end of the cable is full.
- OVS performance inside an appliance VM.
- Running the helper under App Sandbox as a launchd agent.

## Sources

Apple documentation and WWDC:
- https://developer.apple.com/documentation/virtualization
- https://developer.apple.com/documentation/updates/virtualization.md
- https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.virtualization
- https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.vm.networking
- https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.hypervisor.md
- https://developer.apple.com/documentation/virtualization/adding-the-virtualization-entitlement-to-your-project
- https://developer.apple.com/documentation/virtualization/vzvirtiosocketdevice.md
- https://developer.apple.com/documentation/virtualization/vzvirtiosocketlistener.md
- https://developer.apple.com/documentation/virtualization/vzvirtioconsoledeviceserialportconfiguration.md
- https://developer.apple.com/documentation/virtualization/vzshareddirectory.md
- https://developer.apple.com/documentation/virtualization/vzfilehandlenetworkdeviceattachment
- https://developer.apple.com/documentation/virtualization/vzfilehandlenetworkdeviceattachment/maximumtransmissionunit
- https://developer.apple.com/documentation/virtualization/vzvmnetnetworkdeviceattachment
- https://developer.apple.com/documentation/vmnet
- https://developer.apple.com/documentation/vmnet/vmnet_network_configuration_create(_:_:)
- https://developer.apple.com/documentation/vmnet/operating_modes_t/vmnet_host_mode
- https://developer.apple.com/documentation/vmnet/vmnet_enable_isolation_key
- https://developer.apple.com/documentation/virtualization/vzdiskimagestoragedeviceattachment.md
- https://developer.apple.com/documentation/virtualization/vzdiskimagecachingmode.md
- https://developer.apple.com/documentation/virtualization/vzdiskimagesynchronizationmode.md
- https://developer.apple.com/documentation/diskimagekit.md
- https://developer.apple.com/documentation/virtualization/vzvirtualmachine/savemachinestateto(url:completionhandler:).md
- https://developer.apple.com/documentation/virtualization/vzvirtualmachine/restoremachinestatefrom(url:completionhandler:).md
- https://developer.apple.com/documentation/virtualization/vzvirtualmachineconfiguration/validatesaverestoresupport().md
- https://developer.apple.com/documentation/virtualization/vzcustomvirtiodevice.md
- https://developer.apple.com/documentation/virtualization/vzcustomvirtiodevice/guestmemorymapping(atphysicaladdress:length:).md
- https://developer.apple.com/documentation/virtualization/vzguestmemorymapping.md
- https://developer.apple.com/documentation/virtualization/vzvirtiotraditionalmemoryballoondevice.md
- https://developer.apple.com/documentation/virtualization/vzgenericplatformconfiguration.md
- https://developer.apple.com/documentation/virtualization/vzgenericplatformconfiguration/isnestedvirtualizationsupported
- https://developer.apple.com/documentation/virtualization/vzlinuxrosettadirectoryshare.md
- https://developer.apple.com/documentation/virtualization/vzmacosbootloader.md
- https://developer.apple.com/documentation/virtualization/vzerror/code/virtualmachinelimitexceeded.md
- https://developer.apple.com/documentation/virtualization/vzmacguestprovisioningoptions.md
- https://developer.apple.com/documentation/hypervisor/hv_vm_map(_:_:_:_:).md
- https://developer.apple.com/documentation/endpointsecurity/es_new_descendants_client(_:_:)
- https://developer.apple.com/documentation/macos-release-notes/macos-big-sur-11_0_1-universal-apps-release-notes
- https://developer.apple.com/documentation/security/hardened-runtime
- https://developer.apple.com/support/xcode/
- https://developer.apple.com/videos/play/wwdc2023/10007/
- https://developer.apple.com/videos/play/wwdc2026/224/

Apple developer forums (staff answers and reports):
- https://developer.apple.com/forums/thread/702319
- https://developer.apple.com/forums/thread/698220
- https://developer.apple.com/forums/thread/731132
- https://developer.apple.com/forums/thread/772288
- https://developer.apple.com/forums/thread/783894
- https://developer.apple.com/forums/thread/822658
- https://developer.apple.com/forums/thread/828750
- https://developer.apple.com/forums/thread/830124
- https://developer.apple.com/forums/thread/849418

Source code and maintainers:
- https://github.com/lima-vm/lima (pkg/driver/vz, Makefile, vz.entitlements)
- https://github.com/crc-org/vfkit (Makefile, vf.entitlements, pkg/vf/virtionet.go, doc/usage.md)
- https://github.com/Code-Hex/vz and https://github.com/Code-Hex/vz/wiki/How-to-debug-guest-with-virtualization-framework
- https://github.com/openai/tart and https://github.com/openai/tart-guest-agent
- https://github.com/utmapp/UTM (macOS entitlements, PR 7880, issue 6700)
- https://github.com/containers/gvisor-tap-vsock (issue 367)
- https://github.com/containers/libkrun/pull/556
- https://github.com/nirs/vmnet-helper and https://github.com/nirs/vmnet-broker
- https://github.com/cirruslabs/softnet
- https://github.com/apple/container and https://github.com/apple/containerization
- https://github.com/openai/codex/blob/main/codex-rs/sandboxing/src/seatbelt.rs
- https://github.com/anthropics/sandbox-runtime
- https://chromium.googlesource.com/chromium/src/+/main/sandbox/mac/seatbelt.cc
- https://raw.githubusercontent.com/qemu/qemu/master/qapi/dump.json
- https://raw.githubusercontent.com/qemu/qemu/master/dump/dump.c
- https://www.qemu.org/docs/master/system/invocation.html
- https://www.qemu.org/docs/master/system/arm/vmapple.html
- https://github.com/volatilityfoundation/volatility3 (layers, PR 1088, releases)
- https://github.com/kevoreilly/CAPEv2 (utils/rooter.py, machinery)
- https://capev2.readthedocs.io/en/latest/installation/host/routing.html
- https://capev2.readthedocs.io/en/latest/installation/guest/saving.html
- https://docs.openvswitch.org/en/latest/faq/configuration/
- https://docs.openvswitch.org/en/latest/tutorials/ovs-conntrack/
- https://pkgs.alpinelinux.org/package/v3.25/community/aarch64/openvswitch
- https://gitlab.alpinelinux.org/alpine/aports/-/raw/master/main/linux-lts/virt.x86_64.config
- https://wiki.nftables.org/wiki-nftables/index.php/Bridge_filtering
- https://man7.org/linux/man-pages/man8/tc-mirred.8.html
- https://github.com/mandiant/flare-fakenet-ng
- https://docs.remnux.org/discover-the-tools/explore+network+interactions/services
- https://www.netresec.com/?page=PolarProxy
- https://docs.mitmproxy.org/stable/howto/transparent/
- https://docs.velociraptor.app/docs/overview
- https://docs.velociraptor.app/docs/deployment/security/
- https://docs.velociraptor.app/docs/deployment/offline_collections/
- https://docs.velociraptor.app/docs/artifacts/
- https://github.com/Velocidex/velociraptor
- https://raw.githubusercontent.com/firecracker-microvm/firecracker/main/docs/snapshotting/snapshot-support.md
- https://raw.githubusercontent.com/firecracker-microvm/firecracker/main/docs/snapshotting/random-for-clones.md
- https://docs.aws.amazon.com/lambda/latest/dg/snapstart-uniqueness.html
- https://raw.githubusercontent.com/e2b-dev/infra/main/docs/ARCHITECTURE.md
- https://docs.fly.io/reference/suspend-resume
- https://uapi-group.org/specifications/specs/vmgenid/
- https://github.com/tklengyel/drakvuf
- https://github.com/kunai-project/sandbox

Vulnerability records and security pages:
- https://nvd.nist.gov/vuln/detail/CVE-2026-77179
- https://nvd.nist.gov/vuln/detail/CVE-2026-47243
- https://nvd.nist.gov/vuln/detail/CVE-2026-53657
- https://nvd.nist.gov/vuln/detail/CVE-2023-32684
- https://nvd.nist.gov/vuln/detail/CVE-2026-60108
- https://nvd.nist.gov/vuln/detail/CVE-2026-60109
- https://www.wireshark.org/security/
- https://access.redhat.com/security/cve/CVE-2020-8036

Papers and third-party material:
- https://www.ndss-symposium.org/ndss2003/virtual-machine-introspection-based-architecture-intrusion-detection/
- https://techrep.csc.ncsu.edu/2010/TR-2010-4.pdf
- https://eclecticlight.co/2023/10/21/what-happens-when-you-run-a-macos-vm-on-apple-silicon/
- https://eclecticlight.co/2022/08/04/virtualisation-on-apple-silicon-macs-8-how-apple-limits-vms/
- https://brentfitzgerald.com/posts/lima-vms-from-a-sandboxed-agent/
- https://openai.com/index/inside-the-codex-sandbox/
- https://learn.microsoft.com/windows/arm/apps-on-arm-x86-emulation
- https://evasions.checkpoint.com/src/MacOS/macos.html
- https://www.macrumors.com/2026/06/03/macos-27-wont-run-on-these-macs/
- https://appleinsider.com/articles/25/06/09/macos-tahoe-is-the-last-big-update-for-intel-macs
