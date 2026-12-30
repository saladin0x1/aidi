// A shell for the user in a guest that has no network (ADR 0017).
//
// The guest's sshd listens on vsock, which only the process that owns the VM
// can dial. This passes it on as a socket file in the run folder, which only
// this user can open. That file is the lock: the guest asks for no password.
//
// The host always dials. No vsock listener exists here, so a guest can never
// open a connection to the Mac.
import Foundation
import Virtualization

private let shellPort: UInt32 = 22
private let maxShells = 4

/// Belongs to `vmQueue`.
final class ShellSocket {
	private let path: String
	private let source: DispatchSourceRead
	private weak var machine: VZVirtualMachine?
	private var live = 0

	/// Nil when the socket cannot be made. The guest then runs without a shell.
	init?(path: String, machine: VZVirtualMachine) {
		var address = sockaddr_un()
		address.sun_family = sa_family_t(AF_UNIX)
		// macOS allows 103 bytes. A deep home folder can exceed that.
		guard path.utf8.count < MemoryLayout.size(ofValue: address.sun_path) else {
			log("no shell: the path of its socket is too long")
			return nil
		}
		withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path.utf8) }
		let listener = socket(AF_UNIX, SOCK_STREAM, 0)
		let bound = withUnsafePointer(to: &address) {
			$0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(listener, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
		}
		guard listener >= 0, bound == 0, chmod(path, 0o600) == 0, listen(listener, 4) == 0,
		      fcntl(listener, F_SETFD, FD_CLOEXEC) == 0, fcntl(listener, F_SETFL, O_NONBLOCK) == 0
		else {
			log("no shell: \(String(cString: strerror(errno)))")
			if listener >= 0 { close(listener) }
			return nil
		}
		self.path = path
		self.machine = machine
		source = DispatchSource.makeReadSource(fileDescriptor: listener, queue: vmQueue)
		source.setCancelHandler { close(listener) }
		source.setEventHandler { [weak self] in self?.answer(accept(listener, nil, nil)) }
		source.resume()
	}

	func finish() {
		source.cancel()
		unlink(path)
	}

	private func answer(_ client: Int32) {
		guard client >= 0 else { return }
		guard live < maxShells, let device = machine?.socketDevices.first as? VZVirtioSocketDevice else {
			close(client)
			return
		}
		live += 1
		device.connect(toPort: shellPort) { result in
			switch result {
			case .success(let connection):
				join(client, connection) { self.live -= 1 }
			case .failure:
				// The guest is still booting, or its image has no shell. The caller tries again.
				close(client)
				self.live -= 1
			}
		}
	}
}

/// Carries bytes both ways until one side ends. `done` runs on `vmQueue`.
private func join(_ client: Int32, _ connection: VZVirtioSocketConnection, done: @escaping () -> Void) {
	let guest = connection.fileDescriptor
	let both = DispatchGroup()
	for fd in [client, guest] {
		_ = fcntl(fd, F_SETFD, FD_CLOEXEC)
		_ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) & ~O_NONBLOCK)
	}
	for (from, to) in [(client, guest), (guest, client)] {
		both.enter()
		Thread.detachNewThread {
			carry(from, to)
			// SSH has no use for a half-open connection, and this wakes the other thread.
			shutdown(client, SHUT_RDWR)
			shutdown(guest, SHUT_RDWR)
			both.leave()
		}
	}
	both.notify(queue: vmQueue) {
		close(client)
		connection.close()
		done()
	}
}

private func carry(_ from: Int32, _ to: Int32) {
	var chunk = [UInt8](repeating: 0, count: 64 * 1024)
	while true {
		let count = read(from, &chunk, chunk.count)
		if count < 0, errno == EINTR { continue }
		if count <= 0 { return }
		var sent = 0
		while sent < count {
			let part = chunk[sent..<count].withUnsafeBytes { write(to, $0.baseAddress, $0.count) }
			if part < 0, errno == EINTR { continue }
			if part <= 0 { return }
			sent += part
		}
	}
}
