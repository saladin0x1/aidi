# Windows lab guests: minimal, built from scratch, and warm

> Research note for Aïdi. Last reviewed 2026-12-11.
>
> Scope: how to get a minimal Windows guest for malware runs, built from
> Microsoft's own media by a recorded recipe, that starts fast and is fresh
> for every run: which images exist, what to strip and switch off, what QEMU
> on a Mac can and cannot do, how to save and restore a running Windows, and
> what a restored guest shares with every other run. Feeds ADRs 0005, 0006,
> and 0008.
>
> Method: two parallel web research passes (Windows images and hardening;
> warm starts) over primary sources, cross-checked against each other and
> against this Mac: an Intel MacBookPro16,2 (8 CPUs, 16 GiB) on macOS 15.7.7
> with QEMU 11.0.0 (Homebrew). Local checks queried QEMU's device, firmware,
> and migration lists with no guest booted. Nothing was downloaded or
> installed; three PDFs a web tool cached automatically were deleted unread.

Source tags: **[MS]** Microsoft documentation or evaluation pages, **[src]**
source code, **[doc]** official project or vendor documentation, **[maint]**
a maintainer or vendor engineering post, **[3p]** a blog, forum, issue, or
aggregator, **[local]** observed on the Mac above, **[inference]** reasoning,
not a source.

## Executive conclusion

1. **Windows runs under QEMU, and an Intel Mac is the better Windows host.**
   Virtualization.framework runs only macOS and Linux [Apple]. On Intel, hvf
   runs x64 Windows at hardware speed; on Apple silicon, x64 Windows needs
   slow emulation, or Windows on Arm, where Prism runs only user-mode x64
   code [MS].
2. **Build our own image from Microsoft's ISO.** Every free option is an
   evaluation (90 days for client, 180 for Server). Prebuilt "debloated"
   images grant no licence and have no provenance; a recorded recipe does the
   same work traceably. Strip consumer extras, keep what malware relies on.
3. **One step stays manual.** On client Windows, Microsoft documents no
   unattended way to switch off Tamper Protection [MS]; it is one click in
   Windows Security during the build. Everything else is policy in the
   answer file. BitLocker device encryption must be prevented, or the host
   sees only ciphertext on the guest disk [MS].
4. **Secure Boot is impossible under hvf here.** QEMU's Secure Boot firmware
   requires SMM, and SMM is refused under hvf [local]. The build skips the
   Windows 11 Secure Boot check; IoT Enterprise LTSC treats it as optional
   [MS].
5. **Warm starts: restore a saved RAM state, on demand, one guest at a time.**
   Save the idle guest once to an immutable state file (file migration with
   mapped-ram); each run restores it in a fresh QEMU process over a fresh
   overlay. This is **unproven for Windows on Intel hvf**: QEMU 11.0 does not
   restore the guest TSC offset and some exception state [src], and UTM keeps
   suspend disabled on x86 [3p]. It must be validated by repeated restores
   before it replaces cold boot.
6. **A restored guest is not fully fresh.** Clock, RNG state until the next
   reseed, SID, MachineGuid, computer name, and MAC are shared by every run
   from one state. The clock is reset after restore; the rest is recorded in
   each run's provenance.

## 1. What Microsoft offers (checked 2026-12-11)

| Image | Arch | Length | Published hashes | Notes |
| --- | --- | --- | --- | --- |
| Windows 11 Enterprise Evaluation 26H2 | x64, Arm64 | 90 days | x64 only (KB5130867) [MS] | Build 26300.9457 [3p]; 24H2 and 25H2 evaluations withdrawn [MS] |
| Windows 11 Enterprise LTSC 2024 Evaluation | x64 | 90 days | not listed [MS] | No Store, fewer feature updates |
| Windows 11 IoT Enterprise LTSC 2024 Evaluation | x64, ARM64 | 90 days | PDF list including ARM64 [MS, not opened] | TPM and Secure Boot optional, BIOS boot allowed [MS] |
| Windows Server 2025 Evaluation | x64 | 180 days | none found | Must activate online within 10 days or it shuts down [MS] |
| Windows 10 Enterprise Evaluation | x64 | — | — | Page redirects to an end-of-support post [MS]; LTSC 2021 reportedly still downloadable [3p] |

At expiry, or unactivated: black desktop, a "not genuine" notice, and a
shutdown every hour [MS]. Rearm counts are undocumented for client
evaluations and reported as 2 (client) or 6 (Server) [3p]. The pages address
IT professionals evaluating for an organisation; whether that covers a
personal lab was not established, and freezing the guest clock to dodge
expiry would both risk the licence terms and break forensic invariant 6
[inference]. The image is re-baked before it expires instead.

## 2. What malware sandboxes run

- ANY.RUN: Windows 7, Windows 10 x64 (free since July 2024), Windows 11 x64
  (paid), Windows Server (since March 2026) [3p][doc].
- Joe Sandbox Cloud: Windows 7, 10, and 11 x64 [doc]. Hatching Triage
  reports show Windows 10 2004 and Windows 11 images, with Windows 7 being
  retired [3p]. VMRay added Windows 11 23H2 in 2024 [doc].
- CAPEv2 recommends Windows 10 or Windows 11 23H2 with UAC disabled,
  Defender real-time protection, updates, and firewall off, debloating, and
  automatic logon; its agent is Python [doc].
- Windows 10 and 11 dominate because that is what malware targets; Windows 7
  is fading because modern loaders no longer run fully on it [3p][inference].

## 3. Building a minimal image from scratch

The recipe, run by a script under QEMU, every step recorded [inference unless tagged]:

1. Verify the ISO against Microsoft's published SHA-256 and record it.
2. Unattended install (`autounattend.xml`) with **no network card**: a local
   administrator with automatic logon (the old "no Microsoft account" tricks
   were removed in 2025; an answer-file local account remains [3p]),
   `PreventDeviceEncryption` [MS], and the Windows 11 setup check bypass for
   Secure Boot (and TPM where no `swtpm` is used) [3p].
3. Strip consumer components offline or at first boot: provisioned Store
   apps, Copilot, widgets, OneDrive, Teams, Xbox, and similar, as
   tiny11builder does to an official ISO [doc], but in Aïdi's own script.
4. Keep what malware and its loaders rely on: PowerShell, WMI, Windows
   Script Host, `cmd`, the in-box .NET Framework, Task Scheduler, BITS,
   certificate stores, and the normal desktop shell. Server Core and Nano
   Server lack the shell and Win32 surface many samples expect.
5. Switch off interference (section 4), then disable scheduled tasks that
   would fire during runs, hibernation, the page file if RAM allows, SysMain,
   and Search indexing, so the saved state is small and quiet.
6. Install only the drivers needed (storage, network if any, `vioserial` for
   the agent channel) and the Go agent as a start-up scheduled task.
7. Zero free space and compact the disk, shut down, mark the image
   immutable, and record its SHA-256, the firmware variables file, the TPM
   state if any, the QEMU version, and the full QEMU argument list.

Layers sit on top of this base as further copy-on-write images: a
victim-realism layer (runtimes, a PDF reader, user artefacts) and, for
analysis VMs rather than victims, an analyst-tools layer (the role FLARE-VM
plays). The base itself stays minimal and rarely changes.

### Third-party "debloated" Windows

- tiny11builder is a script applied to an official ISO, x64 and ARM64; its
  Core variant removes Defender and cannot be serviced [doc]. AtlasOS and
  ReviOS are playbooks applied to an installed Windows [3p]. Ghost Spectre
  and circulating tiny11 ISOs are prebuilt, redistributed images [3p].
- None grants a licence. Prebuilt images have no Microsoft hash and unknown
  changes, so their provenance cannot be established: rejected. Script-based
  tools are auditable, but Aïdi's own recipe gives the same result with full
  provenance.

## 4. Switching off Microsoft's interference

| Interference | Why it matters | Method | Status |
| --- | --- | --- | --- |
| Tamper Protection | blocks every other Defender change | Windows Security toggle; registry and policy changes "might appear to succeed" but are blocked [MS] | one manual step per image build |
| Defender Antivirus | removes samples | policy after Tamper Protection is off; `DisableAntiSpyware` is ignored on current platforms [MS]; Server: `Uninstall-WindowsFeature Windows-Defender` [MS] | client: policy; Server: durable removal |
| Cloud protection and sample submission | **uploads samples to Microsoft** | `SpyNetReporting=0`, `SubmitSamplesConsent=2` [MS] | policy; the air gap blocks it anyway |
| SmartScreen | blocks unknown executables | `EnableSmartScreen=0`, app install control "Anywhere" [MS] | policy |
| Smart App Control | blocks unsigned code | Windows Security; FAQ says it can be re-enabled, users report otherwise [MS][3p] | off at build |
| Windows Update, Store, Delivery Optimization | change the image between runs | update access disabled, blank `WUServer`, Store auto-download off, DO mode 99 [MS] | policy |
| Telemetry, error reporting | noise in captures | `AllowTelemetry=0` (Enterprise) [MS]; WER policy not verified | policy |
| BitLocker device encryption | host sees ciphertext | `PreventDeviceEncryption` [MS] | answer file |
| UAC | CAPE disables it [doc] | per profile | trade-off: disabling hides UAC-bypass behaviour [inference] |
| Mark-of-the-Web | phishing payloads carry it | written per sample as a recorded run parameter, not disabled globally [inference] | per run |
| VBS, memory integrity, Credential Guard | on by default on eligible new devices [MS] | QEMU's x86 hvf exposes no VMX to the guest [src] | cannot run on Intel hvf [inference] |

Because the golden image is frozen and air-gapped, settings made once during
the build hold for every run [inference]. If Microsoft changes the Tamper
Protection path, only the build step changes.

## 5. Firmware, TPM, and Secure Boot under hvf

- QEMU's `edk2-x86_64-secure-code.fd` descriptor declares `requires-smm` and
  `secure-boot`, for `pc-q35-*` machines only [local]. This QEMU binary
  carries the error "System Management Mode not supported by this
  hypervisor", and its accelerators are `tcg` and `hvf` [local]; QEMU enables
  SMM only under TCG or KVM [src]. The non-Secure-Boot `edk2-x86_64-code.fd`
  with a private variables copy is the usable firmware.
- Windows 11 24H2 and later need SSE4.2 and POPCNT, so `-cpu qemu64` fails and
  `-cpu host` works; hvf passes both flags through [3p][src].
- TPM: QEMU has `tpm-crb` and `tpm-tis` [local], which need the `swtpm`
  backend, not installed here [local]. Its state would be stored and copied
  per run like the firmware variables [inference].
- virtio-win drivers for Windows 10 and later are Microsoft
  attestation-signed, not WHQL, which Windows 10 desktop and later accept
  [doc][MS].

## 6. Warm starts

### Mechanisms

| Mechanism | Works with golden disk plus per-run overlay | Notes |
| --- | --- | --- |
| File migration (`migrate file:`, `-incoming defer`, `migrate-incoming file:`) | yes, if the disk and device configuration match the save | the incoming side opens the state file read-only, so many runs can restore one file [src] |
| `mapped-ram` capability (QEMU 9.0+) | yes | fixed file offset per page, zero pages skipped, seekable file, best on a stopped VM [doc]; present here [local] |
| Internal snapshots (`savevm`, `snapshot-load`) | no | stored inside the qcow2; internal and external snapshots "don't really mix well" [maint] |
| `background-snapshot` | — | needs Linux write tracking; not on macOS [doc] |
| VM templating (`memory-backend-file`, `x-ignore-shared`) | in principle | hvf maps any page-aligned RAM [src]; no report of it on Intel hvf; shared pages between concurrent hostile guests are a side-channel risk Kata warns about [doc] |

### hvf limits

- Intel: a guest CPU with `invtsc` blocks migration, "State blocked by
  non-migratable CPU device (invtsc flag)" [local][src], yet real Intel CPUs
  report `invtsc`, so a migratable guest is slightly less realistic. In QEMU
  11.0 the hvf code does not write back the TSC offset or CR2 and does not
  read back exception or NMI injection state [src]. UTM keeps QEMU suspend
  disabled on x86-64; one user reports it working on a 2019 Intel MacBook Pro
  [3p]. No published report of a Windows restore on Intel hvf was found.
- Apple silicon: the virtual timer is saved and its offset recomputed
  [src]. QEMU 11.1's in-kernel vGIC saves an opaque blob that is probably tied
  to the macOS version [src][inference]; a saved state is tied to the exact
  QEMU and macOS versions either way.

### Latency

- Linux host benchmarks: an idle 32 GiB guest restored in 4.40 s (legacy) and
  1.18 s (mapped-ram); 30 GiB of dirty memory in 14.3 s and 6.47 s with
  direct I/O and multifd [maint]. Restore time grows with non-zero memory and
  disk speed; device state is small except video memory [doc].
- macOS has no `O_DIRECT`, so restores go through the page cache [src]: repeat
  restores run at memory speed but consume cache.
- No macOS or hvf figures exist. For a 4 GiB Windows guest with 1.5 to 2.5
  GiB of non-zero memory, 0.5 to 2 s is an estimate to measure [inference].
- ANY.RUN states 10 to 20 seconds to start a Windows 10 VM [3p].

### Recommended design (Intel)

Build once: install and compact the golden disk; boot it, let it idle, stop
it, and `migrate file:state.bin` with mapped-ram; record SHA-256 of both
files, the QEMU version, the full argument list, and the machine type; make
both immutable. Pin QEMU and rebuild the state after any QEMU or macOS
upgrade.

Each run: a new overlay on the golden disk; a fresh QEMU process with the same
arguments, a CPU model without `invtsc`, `vmgenid` (a new GUID per process),
and `-incoming defer`; `migrate-incoming`, then `cont`; the agent must answer
within about 10 s, otherwise cold-boot; set the clock; run; kill QEMU;
delete the overlay.

Pool: on 16 GiB with no page sharing, one guest at a time, at most two at
3 to 4 GiB each. Restore on demand instead of keeping idle guests booted
[inference].

## 7. Freshness after restore

- **Clock.** A restored guest keeps the clock of the save [3p], and Windows
  gets no wake event to re-read the RTC [inference]. The host sets the time
  after restore, to host UTC or an analyst-chosen time recorded with the run.
  qemu-ga does this with `SetSystemTime` [src]; for Aïdi it is a narrow,
  host-initiated agent operation, which ADR 0006's command list must name.
- **Scheduled tasks.** Tasks that missed their time start after a default
  10-minute delay [MS]: disable them in the image or expect activity about
  ten minutes into a run.
- **RNG.** Windows reseeds its root RNG on a schedule of 1, 3, 9, 27 seconds
  and so on, capped at an hour, pulling from RDRAND/RDSEED when present [MS].
  Microsoft says Windows 10 reseeds when Hyper-V resets VM state and does not
  know about other hypervisors [MS]. A state saved shortly after boot reseeds
  within minutes of restore; one saved after long uptime can repeat output
  for up to an hour [inference].
- **vmgenid.** The GUID is a command-line property, not migrated; after a
  restore QEMU writes the new process's GUID and notifies the guest [src]
  [local, `guid=auto` default]. Microsoft documents it for detecting time
  shifts and Active Directory rollback [MS], not for RNG reseeding outside
  Hyper-V; a 2026 blog claims reseeding [3p]. Use it, do not rely on it.
- **Identity.** SID, MachineGuid, and computer name are identical in every
  run; virtio-net migrates the MAC, so a new MAC on the command line has no
  effect [src]. Air-gapped, this does not change results; with egress, a
  sample's operator could link runs [inference]. Every run records that these
  are shared. Save the state with no open TCP connections.

## 8. Detection surface

- Changeable: SMBIOS tables via `-smbios`, ACPI OEM IDs via `-machine
  x-oem-id`, MAC address, IDE and SCSI disk model and serial [doc][3p].
  virtio devices reveal Red Hat's PCI vendor ID; AHCI and e1000e are
  stealthier but slower [inference].
- CPUID on hvf is answered from QEMU's model, so `-cpu host,-hypervisor`
  should clear the hypervisor bit (to test); the 0x40000000 signature leaf is
  empty [src].
- Not fixable on hvf: RDTSC is not trapped, so timing checks around exits
  detect the VM; unknown MSRs read as zero instead of faulting [src].
- Guest side, set in the build: screen resolution, RAM (published malware
  thresholds are 1 to 2 GB [3p]; 4 GiB is used), at least 2 vCPUs, disk size,
  user artefacts. A restored guest's uptime is the uptime at save time.
- Reports state that an evasive sample may have behaved differently.

## 9. Apple silicon

- x64 Windows only through TCG emulation, single core by default, "limited
  performance" [doc].
- Windows on Arm under QEMU `virt` with hvf, edk2-aarch64 firmware, and ARM64
  virtio-win works [3p]. Images: 26H2 Enterprise Arm64 evaluation (no
  published hash) or IoT Enterprise LTSC 2024 ARM64 evaluation (hash list).
- Prism emulates x86 and x64 user-mode code only, no drivers, and
  `IsWow64Process2` reveals the Arm host [MS]: kernel-mode samples need the
  Intel Mac or TCG. QEMU 11.1 adds Arm nested virtualization; keep it off.
- macOS 26 is the last release for Intel Macs [3p], so the Intel Windows path
  has a horizon.

## Contradictions and corrections

1. CAPE calls internal snapshots easier; QEMU's block maintainer says they do
   not mix with overlays. Overlays win here.
2. Migration on Intel hvf needs `invtsc` off, while VM-detection hardening
   wants it on.
3. Rearm counts are reported as 2, 3, or 6; `slmgr /dlv` in the guest is
   authoritative.
4. Smart App Control re-enabling: Microsoft's FAQ says possible, users say
   not.
5. Microsoft says Windows Server 2016 and later load only HLK-tested
   drivers, yet attestation-signed virtio-win drivers are reported working on
   Server 2025 [3p].
6. Defender: some sources say offline registry edits or Safe Mode still work
   on 24H2 and later; others say no workaround exists.
7. Microsoft limits RNG rewind detection to Hyper-V; a 2026 blog generalises
   it to any hypervisor with VM Generation ID.

## Not verified

- Save and restore of Windows on Intel hvf: needs a local test (for example
  100 restores, counting failures and blue screens) before it is relied on.
- Restore latency and state size on this Mac.
- `-cpu host,-hypervisor` under hvf.
- The LabConfig setup bypasses on 26H2 and the IoT LTSC evaluation.
- VM templating under hvf.
- Whether the evaluation licence covers a personal research lab (the EULA
  ships inside the ISO and was not read).
- The ISO hash values themselves.

## Sources

Microsoft:
[Windows 11 Enterprise evaluation](https://www.microsoft.com/en-us/evalcenter/evaluate-windows-11-enterprise),
[IoT Enterprise LTSC evaluation](https://www.microsoft.com/en-us/evalcenter/evaluate-windows-11-iot-enterprise-ltsc),
[Windows Server 2025 evaluation](https://www.microsoft.com/en-us/evalcenter/evaluate-windows-server-2025),
[Verify the Enterprise evaluation ISO (KB5130867)](https://support.microsoft.com/servicing/os/windows/docs/2026/09/verify-the-authenticity-of-a-windows-11-enterprise-evaluation-iso-file),
[IoT LTSC 2024 evaluation hashes](https://cdn-dynmedia-1.microsoft.com/is/content/microsoftcorp/microsoft/final/en-us/microsoft-brand/documents/Windows11IoTEnterpriseLTSC2024EvalHashValues.pdf),
[IoT Enterprise system requirements](https://learn.microsoft.com/en-us/windows/iot/iot-enterprise/hardware/system_requirements),
[Tamper Protection configuration](https://learn.microsoft.com/en-us/defender-endpoint/tamper-protection-windows-configure),
[Tamper Protection overview](https://learn.microsoft.com/en-us/defender-endpoint/prevent-changes-to-security-settings-with-tamper-protection),
[DisableAntiSpyware](https://learn.microsoft.com/en-us/windows-hardware/customize/desktop/unattend/security-malware-windows-defender-disableantispyware),
[Defender compatibility without MDE](https://learn.microsoft.com/en-us/defender-endpoint/defender-antivirus-compatibility-without-mde),
[Manage connections to Microsoft services](https://learn.microsoft.com/en-us/windows/privacy/manage-connections-from-windows-operating-system-components-to-microsoft-services),
[Smart App Control FAQ](https://support.microsoft.com/windows/smart-app-control-faq-285ea03d-fa88-4d56-882e-6698afdb7003),
[Memory integrity](https://learn.microsoft.com/en-us/windows/security/hardware-security/enable-virtualization-based-protection-of-code-integrity),
[BitLocker device encryption for OEMs](https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/oem-bitlocker),
[Driver signing offerings](https://learn.microsoft.com/en-us/windows-hardware/drivers/dashboard/driver-signing-offerings),
[x86 emulation on Arm](https://learn.microsoft.com/en-us/windows/arm/apps-on-arm-x86-emulation),
[Task StartWhenAvailable](https://learn.microsoft.com/en-us/windows/win32/taskschd/tasksettings-startwhenavailable),
[Virtual machine generation identifier](https://learn.microsoft.com/en-us/windows/win32/hyperv_v2/virtual-machine-generation-identifier),
[Virtualized domain controller architecture](https://learn.microsoft.com/en-us/windows-server/identity/ad-ds/get-started/virtual-dc/virtualized-domain-controller-architecture),
[Windows 10 random number generation whitepaper](https://aka.ms/win10rng).

QEMU and virtualization:
[migration.json](https://github.com/qemu/qemu/blob/master/qapi/migration.json),
[mapped-ram](https://qemu.readthedocs.io/en/master/devel/migration/mapped-ram.html),
[migration/file.c](https://github.com/qemu/qemu/blob/master/migration/file.c),
[VM templating](https://www.qemu.org/docs/master/system/vm-templating.html),
[vmgenid](https://github.com/qemu/qemu/blob/master/hw/acpi/vmgenid.c),
[vmgenid spec](https://www.qemu.org/docs/master/specs/vmgenid.html),
[x86 hvf.c](https://github.com/qemu/qemu/blob/master/target/i386/hvf/hvf.c),
[x86hvf.c v11.0.0](https://github.com/qemu/qemu/blob/v11.0.0/target/i386/hvf/x86hvf.c),
[x86 hvf CPUID](https://github.com/qemu/qemu/blob/master/target/i386/hvf/x86_cpuid.c),
[Arm hvf.c v11.0.0](https://github.com/qemu/qemu/blob/v11.0.0/target/arm/hvf/hvf.c),
[Arm hvf GICv3 v11.1.0](https://github.com/qemu/qemu/blob/v11.1.0/hw/intc/arm_gicv3_hvf.c),
[hw/i386/x86.c (SMM)](https://github.com/qemu/qemu/blob/master/hw/i386/x86.c),
[edk2 x86_64 secure descriptor](https://github.com/qemu/qemu/blob/master/pc-bios/descriptors/50-edk2-x86_64-secure.json),
[virtio-net.c](https://github.com/qemu/qemu/blob/master/hw/net/virtio-net.c),
[qga commands-win32.c](https://github.com/qemu/qemu/blob/master/qga/commands-win32.c),
[QEMU invocation](https://www.qemu.org/docs/master/system/invocation.html),
[QEMU 11.1.0 release](https://www.qemu.org/2026/08/11/qemu-11-1-0/),
[internal and external snapshots (2021)](https://lists.nongnu.org/archive/html/qemu-devel/2021-08/msg04036.html),
[mapped-ram restore timings](https://lists.libvirt.org/archives/list/devel@lists.libvirt.org/message/M6V3FK7E62Z6AMRCVAMCW74NYDBSP47J),
[mapped-ram with direct I/O timings](https://lists.libvirt.org/archives/list/devel@lists.libvirt.org/message/BGDUBRHJ5ZZNT5FAED2UIFGQNYKTMTCS),
[Kata VM templating](https://github.com/kata-containers/kata-containers/blob/main/docs/how-to/what-is-vm-templating-and-how-do-I-use-it.md),
[UTM Windows guide](https://docs.getutm.app/guides/windows/),
[UTM suspend on x86 (PR 6119)](https://github.com/utmapp/UTM/pull/6119),
[UTM issue 2368](https://github.com/utmapp/UTM/issues/2368),
[virtio-win packaging and signing](https://github.com/virtio-win/virtio-win-pkg-scripts/blob/master/README.md),
[Apple Virtualization](https://developer.apple.com/documentation/virtualization).

Sandboxes and tools:
[CAPE guest creation](https://capev2.readthedocs.io/en/latest/installation/guest/creation.html),
[CAPE guest requirements](https://capev2.readthedocs.io/en/latest/installation/guest/requirements.html),
[CAPE additional configuration](https://capev2.readthedocs.io/en/latest/installation/guest/additional_configuration.html),
[CAPE saving the guest](https://capev2.readthedocs.io/en/latest/installation/guest/saving.html),
[DRAKVUF Sandbox getting started](https://drakvuf-sandbox.readthedocs.io/en/latest/usage/getting_started.html),
[ANY.RUN Windows 10](https://any.run/platforms/windows-10/),
[ANY.RUN Windows 11](https://any.run/platforms/windows-11/),
[ANY.RUN March 2026 release notes](https://any.run/cybersecurity-blog/release-notes-march-2026/),
[Joe Sandbox Cloud](https://joesecurity.org/joe-sandbox-cloud),
[VMRay 2024.4.0](https://www.vmray.com/release-highlights-vmray-platform-2024-4-0/),
[tiny11builder](https://github.com/ntdevlabs/tiny11builder),
[MITRE T1497.001](https://attack.mitre.org/techniques/T1497/001).

Secondary:
[Windows 11 26H2 evaluation ISO](https://pureinfotech.com/windows-11-26h2-evaluation-iso-download/),
[Windows 10 LTSC ISO](https://pureinfotech.com/download-windows-10-ltsc-iso-file/),
[Defender permanent disable (2026)](https://pureinfotech.com/disable-defender-antivirus-permanently-windows-11/),
[Evaluation rearm](https://woshub.com/extend-windows-evaluation-period-rearm/),
[Proxmox: time after RAM-state rollback](https://forum.proxmox.com/threads/auto-sync-guest-time-after-rollback-of-vm-snapshot-with-ram-state.183933/),
[Proxmox: shrink qcow2](https://pve.proxmox.com/wiki/Shrink_Qcow2_Disk_Files),
[Windows 11 local account workaround removed](https://www.ghacks.net/2025/10/07/microsoft-is-killing-another-workaround-to-set-up-windows-11-without-a-microsoft-account/),
[Windows 11 on Apple silicon with QEMU](https://www.lysator.liu.se/~jonass/qemu_win11m1.html),
[Intel Macs end with macOS 26](https://www.macrumors.com/2025/06/09/intel-macs-no-more-updates/).
