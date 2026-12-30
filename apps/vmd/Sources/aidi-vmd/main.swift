// aidi-vmd: Aïdi's VM helper (ADRs 0005 and 0006).
//
// Started by the harness as a child process for one session. It reads
// JSON-RPC requests from standard input and answers on standard output; logs
// go to standard error. When the harness closes its end (or exits), standard
// input ends; aidi-vmd then forces its guests off, removes their files, and
// exits, so neither it nor a guest outlives the session.
import Foundation

func log(_ message: String) {
	FileHandle.standardError.write(Data("aidi-vmd: \(message)\n".utf8))
}

struct Hello: Encodable {
	let `protocol`: String
	let version: String
	let commit: String
}

/// Aïdi's home: images/ holds golden disks, runs/ one folder per live guest.
let home = ProcessInfo.processInfo.environment["AIDI_VMD_HOME"].map { URL(fileURLWithPath: $0) }
	?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".aidi")
let guests = GuestManager(home: home)

/// Answers one request. Every method is listed here; nothing else is reachable.
func handle(_ request: RPCRequest) -> Data {
	switch request.method {
	case "vmd.hello":
		guard let wanted = request.params["protocol"] as? String else {
			return encodeError(request.id, RPCError(.invalidParams, "params.protocol is required"))
		}
		guard wanted == protocolName else {
			return encodeError(request.id, RPCError(.protocolMismatch, "this helper speaks \(protocolName), not \(wanted)"))
		}
		return encodeSuccess(request.id, Hello(protocol: protocolName, version: BuildInfo.version, commit: BuildInfo.commit))
	case "vmd.capabilities":
		guard request.params.isEmpty else {
			return encodeError(request.id, RPCError(.invalidParams, "vmd.capabilities takes no params"))
		}
		return encodeSuccess(request.id, detectCapabilities())
	case "vm.status":
		guard request.params.isEmpty else {
			return encodeError(request.id, RPCError(.invalidParams, "vm.status takes no params"))
		}
		return encodeSuccess(request.id, vmQueue.sync { guests.status() })
	case "vm.create", "vm.start", "vm.show", "vm.stop", "vm.destroy":
		switch vmQueue.sync(execute: { guests.operate(request) }) {
		case .success(let receipt): return encodeSuccess(request.id, receipt)
		case .failure(let error): return encodeError(request.id, error)
		}
	default:
		return encodeError(request.id, RPCError(.methodNotFound, "unknown method: \(request.method)"))
	}
}

let arguments = Array(CommandLine.arguments.dropFirst())
if arguments == ["--version"] {
	print("aidi-vmd \(BuildInfo.version) (\(BuildInfo.commit)) \(protocolName)")
	exit(0)
}
if !arguments.isEmpty {
	log("takes no arguments except --version; the harness drives it over stdin and stdout")
	exit(2)
}

// A vanished parent must end this process through a failed write, not a signal.
signal(SIGPIPE, SIG_IGN)

/// Cleans up and exits. The first caller wins; any other waits for the exit.
let quitLock = NSLock()
func quit() -> Never {
	quitLock.lock()
	guests.shutdown()
	exit(0)
}

let quitSignals = [SIGTERM, SIGINT, SIGHUP].map { number in
	signal(number, SIG_IGN)
	let source = DispatchSource.makeSignalSource(signal: number, queue: .global())
	source.setEventHandler { quit() }
	source.resume()
	return source
}

/// Answers requests until standard input ends.
func serve() -> Never {
	let reader = LineReader(fd: STDIN_FILENO, limit: maxRequestBytes)
	while let next = reader.next() {
		let reply: Data
		switch next {
		case .tooLong:
			reply = encodeError(.null, RPCError(.invalidRequest, "request exceeds \(maxRequestBytes) bytes"))
		case .line(let line):
			if line.allSatisfy({ $0 == 0x20 || $0 == 0x09 || $0 == 0x0D }) { continue }
			switch parseRequest(line) {
			case .request(let request): reply = handle(request)
			case .invalid(let failure): reply = encodeError(failure.id, failure.error)
			case .notification(let method):
				log("ignored notification \(method): aidi-vmd/1 answers only requests that carry an id")
				continue
			}
		}
		if !writeMessage(reply) { break }
	}
	quit()
}

// Windows need the main thread, so requests are read on another one.
Thread.detachNewThread { serve() }
runWindows()
