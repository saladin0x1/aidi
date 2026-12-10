// aidi-vmd: Aïdi's VM helper (ADRs 0005 and 0006).
//
// Started by the harness as a child process for one session. It reads
// JSON-RPC requests from standard input and answers on standard output; logs
// go to standard error. When the harness closes its end (or exits), standard
// input ends and aidi-vmd exits, so it never outlives the session.
//
// Milestone 1 implements the handshake and capability report only. It does
// not create, start, or touch any virtual machine.
import Foundation

func log(_ message: String) {
	FileHandle.standardError.write(Data("aidi-vmd: \(message)\n".utf8))
}

struct Hello: Encodable {
	let `protocol`: String
	let version: String
	let commit: String
}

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
	if !writeMessage(reply) { exit(0) }
}
exit(0)
