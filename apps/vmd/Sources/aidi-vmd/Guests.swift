// Disposable Linux guests under Virtualization.framework (ADRs 0005 and 0006).
//
// A guest gets a copy-on-write clone of a golden disk, a small read-only seed
// disk, a one-way serial log, an entropy device, and a vsock device for the user's shell (Shell.swift), and a
// screen if the request asks for one. It gets no network, shared folder, clipboard, or input device. Each guest starts once and is then destroyed.
//
// Every guest and every table here belongs to `vmQueue`. Requests enter it
// synchronously; the framework calls back on it.
import CryptoKit
import Foundation
import Virtualization

let vmQueue = DispatchQueue(label: "aidi-vmd.guests")

private let guestCPUs = 2
private let guestMemoryBytes: UInt64 = 1 << 30
private let serialLimitBytes = 16 << 20
private let stopGraceSeconds = 20.0
private let maxOperations = 4096
let screenWidth = 1024
let screenHeight = 768

/// ADR 0006 decision 14. "running" means the virtual CPUs run, not that the
/// guest finished booting; only its serial log can suggest that.
enum GuestState: String, Encodable {
	case creating, booting, running, stopping, stopped, failed, orphaned
}

struct GuestReport: Encodable {
	let vm: String
	let image: String?
	let state: GuestState
	let reason: String?
	let serialLog: String?
	let serialBytes: Int
	let serialTruncated: Bool

	enum CodingKeys: String, CodingKey {
		case vm, image, state, reason, serialLog, serialBytes, serialTruncated
	}

	// Written out so that absent values are null, as the schema requires.
	func encode(to encoder: Encoder) throws {
		var fields = encoder.container(keyedBy: CodingKeys.self)
		try fields.encode(vm, forKey: .vm)
		try fields.encode(image, forKey: .image)
		try fields.encode(state, forKey: .state)
		try fields.encode(reason, forKey: .reason)
		try fields.encode(serialLog, forKey: .serialLog)
		try fields.encode(serialBytes, forKey: .serialBytes)
		try fields.encode(serialTruncated, forKey: .serialTruncated)
	}
}

struct Receipt: Encodable {
	let operation: String
	let guest: GuestReport
}

struct StatusReport: Encodable {
	let lastSeq: Int
	let guests: [GuestReport]
}

private struct GuestEvent: Encodable {
	struct Params: Encodable {
		let seq: Int
		let guest: GuestReport
	}
	let jsonrpc = "2.0"
	let method = "vm.event"
	let params: Params
}

private func systemError(_ what: String) -> RPCError {
	RPCError(.hostFailure, "\(what): \(String(cString: strerror(errno)))")
}

/// What a guest is for. A "prepare" guest finishes Ubuntu's first boot so that
/// its disk can become a golden image; every other guest is a "run".
enum GuestPurpose: String {
	case run, prepare
}

/// Printed on the console when preparation succeeded.
private let preparedMarker = "AIDI-PREPARED-2"

/// Turns a stock Ubuntu cloud image into one that boots fast and offline. It
/// switches off services that need a network or repeat first-boot work, sends
/// boot messages to the serial log, and removes every identity a clone must
/// not share: machine id, random seed, and SSH host keys.
///
/// It also gives the guest a shell for the user (ADR 0017): an sshd on vsock
/// port 22 that asks for no password. Nothing but the Mac can reach vsock, and
/// there the socket file decides who may connect. Its host key is made per boot.
/// The screen logs in by itself and joins the same tmux session, so the window
/// shows what the user does over SSH. `KillMode=process` keeps that session when
/// SSH ends; systemd would otherwise kill it with the connection.
private let prepareScript = """
set -eu
systemctl mask snapd.service snapd.socket snapd.seeded.service snapd.apparmor.service snapd.autoimport.service \\
  snapd.core-fixup.service snapd.recovery-chooser-trigger.service systemd-networkd-wait-online.service \\
  apport.service pollinate.service ModemManager.service multipathd.service multipathd.socket unattended-upgrades.service \\
  fwupd-refresh.timer motd-news.timer apt-daily.timer apt-daily-upgrade.timer update-notifier-download.timer \\
  update-notifier-motd.timer e2scrub_reap.service plymouth-quit-wait.service
mkdir -p /etc/default/grub.d
echo 'GRUB_CMDLINE_LINUX_DEFAULT="console=tty1 console=hvc0"
GRUB_TIMEOUT=0' > /etc/default/grub.d/99-aidi.cfg
update-grub
touch /etc/cloud/cloud-init.disabled
passwd -d root
echo '[Unit]
Description=Host key for the shell of Aidi
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/bin/ssh-keygen -q -t ed25519 -N "" -f /run/aidi-ssh-key' > /etc/systemd/system/aidi-ssh-key.service
echo '[Unit]
Description=Shell for the user of Aidi
[Socket]
ListenStream=vsock::22
Accept=yes
[Install]
WantedBy=sockets.target' > /etc/systemd/system/aidi-ssh.socket
echo '[Unit]
Description=Shell for the user of Aidi
Requires=aidi-ssh-key.service
After=aidi-ssh-key.service
[Service]
RuntimeDirectory=sshd
RuntimeDirectoryPreserve=yes
ExecStart=-/usr/sbin/sshd -i -h /run/aidi-ssh-key -o UsePAM=no -o PermitRootLogin=yes -o PasswordAuthentication=yes -o PermitEmptyPasswords=yes
StandardInput=socket
StandardError=journal
KillMode=process' > /etc/systemd/system/aidi-ssh@.service
systemctl enable aidi-ssh.socket
command -v tmux > /dev/null
echo 'set -g window-size smallest
set -g status off
set -g set-clipboard off' > /etc/tmux.conf
mkdir -p /etc/systemd/system/getty@tty1.service.d
echo '[Service]
ExecStart=
ExecStart=-/sbin/agetty --autologin root --noclear %I $TERM' > /etc/systemd/system/getty@tty1.service.d/aidi.conf
echo '[ "$(tty)" != /dev/tty1 ] || exec tmux new-session -A -s aidi' >> /root/.profile
rm -f /etc/ssh/ssh_host_* /var/lib/systemd/random-seed /var/lib/dbus/machine-id
truncate -s 0 /etc/machine-id
fstrim -a || true
sync
echo \(preparedMarker) > /dev/hvc0
"""

/// First-boot settings for cloud images, read by cloud-init's NoCloud source.
/// No account is created. The guest has no network device, and Ubuntu would
/// wait two minutes for one before offering a login, so it gets a dummy
/// interface that exists only inside the guest and leads nowhere. The address
/// is from a documentation range.
private let seedFiles = [
	"meta-data": "instance-id: aidi\nlocal-hostname: aidi\n",
	"user-data": "#cloud-config\nusers: []\nssh_pwauth: false\n",
	"network-config": "version: 2\ndummy-devices:\n  aidi0:\n    addresses: [192.0.2.1/32]\n    link-local: []\n",
]

private func writeSeedDisk(in dir: URL, _ purpose: GuestPurpose) throws -> URL {
	var seedFiles = seedFiles
	if purpose == .prepare {
		let script = Data(prepareScript.utf8).base64EncodedString()
		seedFiles["user-data"]! += "write_files:\n  - {path: /run/aidi-prepare, encoding: b64, content: \(script)}\nruncmd:\n  - [sh, /run/aidi-prepare]\npower_state: {mode: poweroff, delay: now, condition: true}\n"
	}
	let folder = dir.appendingPathComponent("seed")
	try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
	for (name, text) in seedFiles { try Data(text.utf8).write(to: folder.appendingPathComponent(name)) }
	let disk = dir.appendingPathComponent("seed.iso")
	let tool = Process()
	tool.executableURL = URL(fileURLWithPath: "/usr/bin/hdiutil")
	tool.arguments = ["makehybrid", "-quiet", "-iso", "-joliet", "-default-volume-name", "cidata", "-o", disk.path, folder.path]
	// The helper's own standard output carries the protocol.
	tool.standardInput = FileHandle.nullDevice
	tool.standardOutput = FileHandle.nullDevice
	tool.standardError = FileHandle.nullDevice
	try tool.run()
	tool.waitUntilExit()
	guard tool.terminationStatus == 0 else { throw RPCError(.hostFailure, "hdiutil could not write the seed disk") }
	return disk
}

/// Copies guest console output to a file, up to a limit. It keeps draining
/// after the limit so that a noisy guest can neither block nor fill the disk.
private final class SerialLog {
	let path: String
	let attachment: VZFileHandleSerialPortAttachment
	private let pipe = Pipe()
	private let lock = NSLock()
	private var written = 0
	private var dropped = false

	init(path: String) throws {
		self.path = path
		let output = open(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
		guard output >= 0 else { throw systemError("serial log") }
		attachment = VZFileHandleSerialPortAttachment(fileHandleForReading: nil, fileHandleForWriting: pipe.fileHandleForWriting)
		let input = pipe.fileHandleForReading.fileDescriptor
		Thread.detachNewThread { [self] in
			var chunk = [UInt8](repeating: 0, count: 64 * 1024)
			while true {
				let count = read(input, &chunk, chunk.count)
				if count < 0, errno == EINTR { continue }
				if count <= 0 { break }
				append(chunk[0..<count], to: output)
			}
			close(output)
		}
	}

	private func append(_ bytes: ArraySlice<UInt8>, to output: Int32) {
		lock.lock()
		defer { lock.unlock() }
		let kept = bytes.prefix(serialLimitBytes - written)
		if kept.count < bytes.count { dropped = true }
		var offset = kept.startIndex
		while offset < kept.endIndex {
			let count = kept[offset...].withUnsafeBytes { write(output, $0.baseAddress, $0.count) }
			if count < 0, errno == EINTR { continue }
			if count <= 0 {
				dropped = true
				return
			}
			offset += count
			written += count
		}
	}

	var progress: (bytes: Int, truncated: Bool) {
		lock.lock()
		defer { lock.unlock() }
		return (written, dropped)
	}

	/// Drops the helper's own write end; the reader ends when the VM's end closes too.
	func finish() {
		try? pipe.fileHandleForWriting.close()
	}
}

private final class Guest: NSObject, VZVirtualMachineDelegate {
	let id: String
	let image: String
	let dir: URL
	let lock: Int32
	let serial: SerialLog
	let screen: Bool
	var shell: ShellSocket?
	var state = GuestState.creating
	var reason: String?
	var machine: VZVirtualMachine?
	unowned let manager: GuestManager

	init(id: String, image: String, dir: URL, lock: Int32, serial: SerialLog, screen: Bool, manager: GuestManager) {
		self.id = id
		self.image = image
		self.dir = dir
		self.lock = lock
		self.serial = serial
		self.screen = screen
		self.manager = manager
	}

	var report: GuestReport {
		let progress = serial.progress
		return GuestReport(
			vm: id, image: image, state: state, reason: reason,
			serialLog: serial.path, serialBytes: progress.bytes, serialTruncated: progress.truncated
		)
	}

	func guestDidStop(_: VZVirtualMachine) {
		manager.ended(self, .stopped, nil)
	}

	func virtualMachine(_: VZVirtualMachine, didStopWithError error: Error) {
		manager.ended(self, .failed, error.localizedDescription)
	}
}

final class GuestManager {
	private let imagesDir: URL
	private let runsDir: URL
	private var guests: [String: Guest] = [:]
	private var receipts: [String: (request: String, outcome: Result<Receipt, RPCError>)] = [:]
	private var lastSeq = 0

	init(home: URL) {
		imagesDir = home.appendingPathComponent("images")
		runsDir = home.appendingPathComponent("runs")
	}

	// ------------------------------------------------------------- requests

	/// Runs a mutating request once. Repeating it returns the first outcome;
	/// reusing its operation id for anything else is refused.
	func operate(_ request: RPCRequest) -> Result<Receipt, RPCError> {
		let creating = request.method == "vm.create"
		let names: Set<String> = creating ? ["operation", "vm", "image", "purpose", "screen"] : ["operation", "vm"]
		guard Set(request.params.keys) == names,
		      let operation = request.params["operation"] as? String, isName(operation),
		      let id = request.params["vm"] as? String, isName(id)
		else {
			return .failure(RPCError(.invalidParams, "\(request.method) takes exactly \(names.sorted().joined(separator: ", ")); names are 1 to 64 of a-z, 0-9, and -"))
		}
		let image = request.params["image"] as? String
		if creating, image.map(isDigest) != true {
			return .failure(RPCError(.invalidParams, "image must be a lowercase SHA-256"))
		}
		let purpose = (request.params["purpose"] as? String).flatMap(GuestPurpose.init(rawValue:))
		if creating, purpose == nil {
			return .failure(RPCError(.invalidParams, "purpose must be run or prepare"))
		}
		let screen = (request.params["screen"] as? NSNumber).flatMap { CFGetTypeID($0) == CFBooleanGetTypeID() ? $0.boolValue : nil }
		if creating, screen == nil {
			return .failure(RPCError(.invalidParams, "screen must be true or false"))
		}

		let text = [request.method, id, image ?? "", purpose?.rawValue ?? "", screen.map(String.init) ?? ""].joined(separator: "\n")
		let digest = SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
		if let known = receipts[operation] {
			return known.request == digest
				? known.outcome
				: .failure(RPCError(.conflict, "operation \(operation) was already used for a different request"))
		}
		guard receipts.count < maxOperations else {
			return .failure(RPCError(.limitReached, "this session has used its \(maxOperations) operations"))
		}
		let outcome = Result { () throws -> Receipt in
			switch request.method {
			case "vm.create": return Receipt(operation: operation, guest: try create(id, image: image!, purpose!, screen: screen!, operation))
			case "vm.start": return Receipt(operation: operation, guest: try start(id, operation))
			case "vm.show": return Receipt(operation: operation, guest: try show(id, operation))
			case "vm.stop": return Receipt(operation: operation, guest: try stop(id, operation))
			default: return Receipt(operation: operation, guest: try destroy(id, operation))
			}
		}.mapError { $0 as? RPCError ?? RPCError(.hostFailure, $0.localizedDescription) }
		receipts[operation] = (digest, outcome)
		return outcome
	}

	/// This session's guests, then run folders whose helper is gone.
	func status() -> StatusReport {
		let own = guests.values.sorted { $0.id < $1.id }.map(\.report)
		let names = ((try? FileManager.default.contentsOfDirectory(atPath: runsDir.path)) ?? []).sorted()
		let orphans = names.filter { isName($0) && guests[$0] == nil }.compactMap { name -> GuestReport? in
			guard let lock = claimOrphan(name) else { return nil }
			close(lock)
			return orphan(name)
		}
		return StatusReport(lastSeq: lastSeq, guests: own + orphans)
	}

	private func create(_ id: String, image: String, _ purpose: GuestPurpose, screen: Bool, _ operation: String) throws -> GuestReport {
		let live = guests.values.filter { $0.state != .stopped && $0.state != .failed }.count
		let limit = max(1, min(3, Int(ProcessInfo.processInfo.physicalMemory >> 30) / 5))
		guard live < limit else { throw RPCError(.limitReached, "this Mac runs at most \(limit) guests at once") }

		let golden = imagesDir.appendingPathComponent(image).appendingPathComponent("disk.raw")
		var info = stat()
		guard lstat(golden.path, &info) == 0 else { throw RPCError(.notFound, "no golden image \(image)") }
		guard info.st_mode & S_IFMT == S_IFREG, info.st_mode & 0o222 == 0, info.st_uid == getuid() else {
			throw RPCError(.invalidState, "golden image \(image) is not a read-only file of this user")
		}

		try FileManager.default.createDirectory(at: runsDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
		// A backup or snapshot made while a guest runs would keep its disk after it is destroyed.
		var (runs, values) = (runsDir, URLResourceValues())
		values.isExcludedFromBackup = true
		try runs.setResourceValues(values)
		let dir = runsDir.appendingPathComponent(id)
		guard mkdir(dir.path, 0o700) == 0 else {
			throw errno == EEXIST ? RPCError(.conflict, "guest \(id) already exists") : systemError("run folder")
		}
		var lock: Int32 = -1
		do {
			// Created and locked in one step, so no other helper sees this folder as abandoned.
			lock = open(dir.appendingPathComponent("lock").path, O_RDWR | O_CREAT | O_EXCL | O_EXLOCK | O_NONBLOCK | O_CLOEXEC, 0o600)
			guard lock >= 0 else { throw systemError("run lock") }
			try dispatched(dir, "vm.create", operation)
			let disk = dir.appendingPathComponent("disk.raw")
			guard clonefile(golden.path, disk.path, UInt32(CLONE_NOFOLLOW)) == 0 else { throw systemError("clone of the golden disk") }
			guard chmod(disk.path, 0o600) == 0 else { throw systemError("clone permissions") }
			let serial = try SerialLog(path: dir.appendingPathComponent("serial.log").path)
			let guest = Guest(id: id, image: image, dir: dir, lock: lock, serial: serial, screen: screen, manager: self)
			do {
				let machine = VZVirtualMachine(configuration: try configuration(dir: dir, disk: disk, seed: try writeSeedDisk(in: dir, purpose), serial: serial, screen: screen), queue: vmQueue)
				machine.delegate = guest
				guest.machine = machine
			} catch {
				serial.finish()
				throw error
			}
			guests[id] = guest
			emit(guest)
			return guest.report
		} catch {
			try? FileManager.default.removeItem(at: dir)
			if lock >= 0 { close(lock) }
			throw error
		}
	}

	private func configuration(dir: URL, disk: URL, seed: URL, serial: SerialLog, screen: Bool) throws -> VZVirtualMachineConfiguration {
		let boot = VZEFIBootLoader()
		boot.variableStore = try VZEFIVariableStore(creatingVariableStoreAt: dir.appendingPathComponent("efi-vars"))
		let console = VZVirtioConsoleDeviceSerialPortConfiguration()
		console.attachment = serial.attachment
		// The clone is thrown away, so nothing is gained by syncing it to disk.
		let storage = try VZDiskImageStorageDeviceAttachment(url: disk, readOnly: false, cachingMode: .cached, synchronizationMode: .none)
		let seedStorage = try VZDiskImageStorageDeviceAttachment(url: seed, readOnly: true)

		let configuration = VZVirtualMachineConfiguration()
		// A generic platform has a new random machine identifier each time.
		configuration.platform = VZGenericPlatformConfiguration()
		configuration.bootLoader = boot
		configuration.cpuCount = guestCPUs
		configuration.memorySize = guestMemoryBytes
		configuration.storageDevices = [storage, seedStorage].map(VZVirtioBlockDeviceConfiguration.init(attachment:))
		configuration.serialPorts = [console]
		configuration.entropyDevices = [VZVirtioEntropyDeviceConfiguration()]
		configuration.socketDevices = [VZVirtioSocketDeviceConfiguration()]
		if screen {
			// Output only. No keyboard or pointer is added, so nobody can type into the guest.
			let graphics = VZVirtioGraphicsDeviceConfiguration()
			graphics.scanouts = [VZVirtioGraphicsScanoutConfiguration(widthInPixels: screenWidth, heightInPixels: screenHeight)]
			configuration.graphicsDevices = [graphics]
		}
		try configuration.validate()
		return configuration
	}

	private func start(_ id: String, _ operation: String) throws -> GuestReport {
		let guest = try own(id)
		guard guest.state == .creating, let machine = guest.machine else {
			throw RPCError(.invalidState, "guest \(id) is \(guest.state.rawValue); a guest starts only once")
		}
		try dispatched(guest.dir, "vm.start", operation)
		move(guest, .booting)
		machine.start { result in
			switch result {
			case .success:
				guard guest.state == .booting else { return }
				guest.shell = ShellSocket(path: guest.dir.appendingPathComponent("ssh.sock").path, machine: machine)
				self.move(guest, .running)
			case .failure(let error): self.ended(guest, .failed, error.localizedDescription)
			}
		}
		return guest.report
	}

	/// Opens the guest's window on the user's screen, or brings it to the front.
	private func show(_ id: String, _ operation: String) throws -> GuestReport {
		let guest = try own(id)
		guard guest.screen else { throw RPCError(.invalidState, "guest \(id) was created without a screen") }
		guard [.booting, .running, .stopping].contains(guest.state), let machine = guest.machine else {
			throw RPCError(.invalidState, "guest \(id) is \(guest.state.rawValue), so its screen is off")
		}
		try dispatched(guest.dir, "vm.show", operation)
		showWindow(id, machine)
		return guest.report
	}

	/// Asks the guest to shut down, then forces it off after a grace period.
	private func stop(_ id: String, _ operation: String) throws -> GuestReport {
		let guest = try own(id)
		guard guest.state == .running, let machine = guest.machine else {
			throw RPCError(.invalidState, "guest \(id) is \(guest.state.rawValue), not running")
		}
		try dispatched(guest.dir, "vm.stop", operation)
		move(guest, .stopping)
		// A guest that is still booting misses the power button, so it is pressed
		// again until the guest reacts or the grace period ends.
		let deadline = Date().addingTimeInterval(stopGraceSeconds)
		func press() {
			guard guest.state == .stopping else { return }
			guard Date() < deadline else { return forceStop(guest) }
			try? machine.requestStop()
			vmQueue.asyncAfter(deadline: .now() + 2, execute: press)
		}
		press()
		return guest.report
	}

	private func forceStop(_ guest: Guest) {
		guard let machine = guest.machine, machine.canStop else { return }
		machine.stop { error in
			if let error { log("guest \(guest.id) did not stop: \(error.localizedDescription)") }
			else { self.ended(guest, .stopped, "forced off") }
		}
	}

	private func destroy(_ id: String, _ operation: String) throws -> GuestReport {
		if let guest = guests[id] {
			guard [.creating, .stopped, .failed].contains(guest.state) else {
				throw RPCError(.invalidState, "guest \(id) is \(guest.state.rawValue); stop it first")
			}
			try dispatched(guest.dir, "vm.destroy", operation)
			let report = guest.report
			try remove(guest)
			return report
		}
		guard let lock = claimOrphan(id) else { throw RPCError(.notFound, "no guest \(id)") }
		defer { close(lock) }
		try FileManager.default.removeItem(at: runsDir.appendingPathComponent(id))
		return orphan(id)
	}

	// ---------------------------------------------------------------- state

	fileprivate func ended(_ guest: Guest, _ state: GuestState, _ reason: String?) {
		guard [.booting, .running, .stopping].contains(guest.state) else { return }
		move(guest, state, reason)
		if guest.screen { closeWindow(guest.id) }
		guest.shell?.finish()
		guest.shell = nil
		guest.machine = nil
		guest.serial.finish()
	}

	private func move(_ guest: Guest, _ state: GuestState, _ reason: String? = nil) {
		guest.state = state
		guest.reason = reason
		emit(guest)
	}

	private func emit(_ guest: Guest) {
		lastSeq += 1
		let event = GuestEvent(params: .init(seq: lastSeq, guest: guest.report))
		if let data = try? messageEncoder.encode(event) { _ = writeMessage(data) }
	}

	private func own(_ id: String) throws -> Guest {
		guard let guest = guests[id] else { throw RPCError(.notFound, "no guest \(id) in this session") }
		return guest
	}

	private func remove(_ guest: Guest) throws {
		guest.machine = nil
		guest.serial.finish()
		try FileManager.default.removeItem(at: guest.dir)
		close(guest.lock)
		guests[guest.id] = nil
	}

	/// Notes an operation in the run folder before its side effect, so a crash
	/// leaves a trace of what may have started.
	private func dispatched(_ dir: URL, _ method: String, _ operation: String) throws {
		let fd = open(dir.appendingPathComponent("operations").path, O_WRONLY | O_CREAT | O_APPEND | O_NOFOLLOW | O_CLOEXEC, 0o600)
		guard fd >= 0 else { throw systemError("operation record") }
		defer { close(fd) }
		let line = Array("\(ISO8601DateFormatter().string(from: Date())) \(method) \(operation)\n".utf8)
		guard write(fd, line, line.count) == line.count, fsync(fd) == 0 else { throw systemError("operation record") }
	}

	/// Locks a run folder that no live helper holds. The caller closes the lock.
	private func claimOrphan(_ id: String) -> Int32? {
		let dir = runsDir.appendingPathComponent(id)
		var info = stat()
		guard lstat(dir.path, &info) == 0, info.st_mode & S_IFMT == S_IFDIR else { return nil }
		let fd = open(dir.appendingPathComponent("lock").path, O_RDWR | O_EXLOCK | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC)
		if fd >= 0 { return fd }
		// A folder without a lock file is being created, unless it is old.
		guard errno == ENOENT, time(nil) - info.st_mtimespec.tv_sec > 60 else { return nil }
		let folder = open(dir.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
		return folder >= 0 ? folder : nil
	}

	private func orphan(_ id: String) -> GuestReport {
		GuestReport(
			vm: id, image: nil, state: .orphaned, reason: "its helper exited without cleaning up",
			serialLog: nil, serialBytes: 0, serialTruncated: false
		)
	}

	/// Forces every guest off and removes its files. Called once, off `vmQueue`,
	/// when the harness goes away.
	func shutdown() {
		// A guest that is still starting cannot be stopped yet, so this retries.
		let deadline = Date().addingTimeInterval(8)
		while Date() < deadline {
			let active = vmQueue.sync {
				let active = guests.values.filter { [.booting, .running, .stopping].contains($0.state) }
				for guest in active { forceStop(guest) }
				return active.count
			}
			if active == 0 { break }
			usleep(50_000)
		}
		vmQueue.sync {
			for guest in Array(guests.values) {
				guard [.creating, .stopped, .failed].contains(guest.state) else {
					log("guest \(guest.id) could not be confirmed stopped; its folder is left as orphaned")
					continue
				}
				do { try remove(guest) } catch { log("guest \(guest.id): \(error.localizedDescription)") }
			}
		}
	}
}

/// Names become folder names, so only a short, plain alphabet is accepted.
private func isName(_ text: String) -> Bool {
	(1...64).contains(text.utf8.count) && text.utf8.allSatisfy { (0x61...0x7A).contains($0) || (0x30...0x39).contains($0) || $0 == 0x2D }
}

private func isDigest(_ text: String) -> Bool {
	text.utf8.count == 64 && text.utf8.allSatisfy { (0x61...0x66).contains($0) || (0x30...0x39).contains($0) }
}
