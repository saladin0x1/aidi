# ADR 0007: Guest network isolation

- Status: Proposed
- Date: 2026-12-10

## Context

Samples must run without reaching the user's network or the internet unless
the user explicitly approves, and the traffic they produce is evidence.
`AGENTS.md` requires network access to be off by default and egress to be
approved with disclosure of what leaves the machine.

Research (`docs/research/macos-vm-isolation.md`) found:

- `VZFileHandleNetworkDeviceAttachment` connects a guest NIC to a connected
  datagram socket (one Ethernet frame per datagram), needs no restricted
  entitlement, and gives the host no address on the guest's network. It
  validated with an ad-hoc signed binary on Intel macOS 15.7.7.
- macOS 26 vmnet custom networks always put the host on the guest's network;
  their isolation flag only blocks traffic between VMs.
- Bridged networking needs the restricted `com.apple.vm.networking`
  entitlement and exposes the LAN. gvproxy terminates guest TCP on the host
  and parses hostile traffic there.
- Open vSwitch does not run on macOS but fits in an Alpine VM at about 5 MiB,
  adding port mirroring, OpenFlow allowlists with per-flow counters,
  conntrack zones, and MAC pinning. A Linux bridge with nftables covers the
  same ground more simply.
- Packet dissectors are attack surface (Wireshark and Zeek advisories in
  2026); writing a capture needs no dissection.

## Decision

1. **Modes, most isolated first:**
   - **Air-gapped** (default): the guest has no network device.
   - **Sinkhole:** the guest reaches only fake internet services; nothing
     leaves the Mac.
   - **Allowlisted egress:** approved per run, to listed destinations only.
   - **Inbound:** never. There is no port-forwarding interface.
2. **The sample guest's only NIC is a cable.** A file-handle attachment for
   VZ, or a socket netdev for QEMU. Never bridged, vmnet, NAT, or gvproxy on
   the sample side.
3. **A host relay writes the authoritative capture.** `aidi-vmd` relays
   frames between the sample cable and the appliance cable. It writes pcapng
   with direction, hashes it when closed, and counts drops and `ENOBUFS`
   retries. It uses MTU 1500 with `SO_SNDBUF` covering the largest frame and
   `SO_RCVBUF` at four times that, and never parses beyond Ethernet framing.
4. **A network appliance VM.** A small Linux guest (Alpine) runs:
   - OVS as the L2 fabric: port and MAC pinning, per-run flow sets, per-flow
     counters, and a mirror port;
   - nftables or OVS connection tracking for NAT and the egress allowlist;
   - a DNS sinkhole and fake services (INetSim or FakeNet-NG);
   - optional TLS interception, which installs a CA in the victim and is
     recorded as an evidence-altering condition.

   The appliance is tainted by every run and restored from a clean clone
   for the next. A plain bridge with nftables is the fallback if OVS proves a
   burden.
5. **Egress needs approval each run.** Only the appliance ever has an uplink
   (`VZNATNetworkDeviceAttachment`, no entitlement). Each run that uses it
   needs explicit user approval that states what may leave and to where. The
   allowlist, flow counters, and logs become part of the tool run. Routing
   through a VPN exit is recommended.
6. **Traffic is analyzed in a VM.** Zeek, Suricata, tshark, and similar tools
   run only in a separate analysis VM. The host stores and hashes captures
   and never dissects them.

## Consequences

- The appliance costs RAM and boot time for every non-air-gapped run.
- Throughput on Intel is unmeasured, and whether VZ drops frames silently
  when the host end of the cable is full is unknown. Drops are counted at the
  relay but not inside VZ.
- The design is more complex than a single NAT network, which is the price of
  keeping the host off the lab network.

## Alternatives considered

### macOS 26 vmnet custom networks

Rejected for sample guests: the host is always on the network.

### gvproxy

Rejected for sample guests: hostile traffic would be parsed by a host
process, and it has no built-in egress-off mode.

### Bridged networking

Rejected: restricted entitlement and direct exposure of the user's LAN.

### Air-gapped only

Rejected as the only mode: many samples reveal behaviour only when their
network requests are answered.

## Security and forensic impact

The host never joins the lab network, so a compromised guest or appliance
cannot reach host services. The capture is made before any appliance
processing and is hashed on arrival, and hostile traffic is never dissected
on the host. Any data leaving the Mac is approved, scoped, and recorded.
