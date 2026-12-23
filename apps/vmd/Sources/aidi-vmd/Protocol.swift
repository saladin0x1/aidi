// JSON-RPC 2.0 over standard input and output, one message per line (ADR 0006).
//
// The harness is the only peer: it starts aidi-vmd as a child process, so no
// other process can reach these pipes. Input is still parsed strictly, with a
// size limit per line, because a malformed request must fail closed rather
// than be guessed at.
import Foundation

/// The protocol name and major version. A client must speak the same major.
let protocolName = "aidi-vmd/1"

/// Largest accepted request line in bytes. Requests are small control messages.
let maxRequestBytes = 64 * 1024

/// A JSON-RPC id: a number or a string, echoed back unchanged.
enum RPCId: Encodable, Equatable {
	case int(Int)
	case string(String)
	case null

	func encode(to encoder: Encoder) throws {
		var container = encoder.singleValueContainer()
		switch self {
		case .int(let value): try container.encode(value)
		case .string(let value): try container.encode(value)
		case .null: try container.encodeNil()
		}
	}
}

/// Standard JSON-RPC error codes plus aidi-vmd's own (-32000 and below).
enum RPCErrorCode: Int {
	case parseError = -32700
	case invalidRequest = -32600
	case methodNotFound = -32601
	case invalidParams = -32602
	case internalError = -32603
	case protocolMismatch = -32000
	case conflict = -32001
	case invalidState = -32002
	case notFound = -32003
	case limitReached = -32004
	case hostFailure = -32005
}

struct RPCError: Error, Encodable {
	let code: Int
	let message: String

	init(_ code: RPCErrorCode, _ message: String) {
		self.code = code.rawValue
		self.message = message
	}
}

/// A validated request.
struct RPCRequest {
	let id: RPCId
	let method: String
	let params: [String: Any]
}

/// A rejected request: the id to answer with (null when it was unreadable) and why.
struct RequestFailure: Error {
	let id: RPCId
	let error: RPCError

	init(_ id: RPCId, _ error: RPCError) {
		self.id = id
		self.error = error
	}
}

/// What one input line turned out to be.
enum ParsedLine {
	case request(RPCRequest)
	/// A message without an id. JSON-RPC 2.0 (section 4.1) forbids answering it,
	/// and this protocol defines none, so it is logged and ignored.
	case notification(String)
	case invalid(RequestFailure)
}

/// Parses one request line. Anything outside the strict shape is rejected.
func parseRequest(_ line: Data) -> ParsedLine {
	guard let object = try? JSONSerialization.jsonObject(with: line, options: []) else {
		return .invalid(RequestFailure(.null, RPCError(.parseError, "request is not valid JSON")))
	}
	guard let message = object as? [String: Any] else {
		return .invalid(RequestFailure(.null, RPCError(.invalidRequest, "request must be one JSON object; batches are not supported")))
	}
	if message["id"] == nil {
		guard message["jsonrpc"] as? String == "2.0", let method = message["method"] as? String,
		      !method.isEmpty, method.utf8.count <= 64
		else {
			return .invalid(RequestFailure(.null, RPCError(.invalidRequest, "request has no id")))
		}
		return .notification(method)
	}
	let id: RPCId
	switch message["id"] {
	case let number as NSNumber where CFGetTypeID(number) != CFBooleanGetTypeID():
		guard let value = Int(exactly: number.doubleValue) else {
			return .invalid(RequestFailure(.null, RPCError(.invalidRequest, "id must be an integer or a string")))
		}
		id = .int(value)
	case let string as String where !string.isEmpty && string.utf8.count <= 128:
		id = .string(string)
	default:
		return .invalid(RequestFailure(.null, RPCError(.invalidRequest, "id must be an integer or a short string")))
	}
	// The id is read first so every later rejection can be matched to its request.
	let allowed: Set<String> = ["jsonrpc", "id", "method", "params"]
	if let extra = message.keys.sorted().first(where: { !allowed.contains($0) }) {
		return .invalid(RequestFailure(id, RPCError(.invalidRequest, "unexpected member: \(extra)")))
	}
	guard message["jsonrpc"] as? String == "2.0" else {
		return .invalid(RequestFailure(id, RPCError(.invalidRequest, "jsonrpc must be \"2.0\"")))
	}
	guard let method = message["method"] as? String, !method.isEmpty, method.utf8.count <= 64 else {
		return .invalid(RequestFailure(id, RPCError(.invalidRequest, "method must be a short string")))
	}
	var params: [String: Any] = [:]
	if let raw = message["params"] {
		guard let object = raw as? [String: Any] else {
			return .invalid(RequestFailure(id, RPCError(.invalidParams, "params must be an object")))
		}
		params = object
	}
	return .request(RPCRequest(id: id, method: method, params: params))
}

private struct SuccessEnvelope<Result: Encodable>: Encodable {
	let jsonrpc = "2.0"
	let id: RPCId
	let result: Result
}

private struct ErrorEnvelope: Encodable {
	let jsonrpc = "2.0"
	let id: RPCId
	let error: RPCError
}

let messageEncoder: JSONEncoder = {
	let encoder = JSONEncoder()
	encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
	return encoder
}()

func encodeSuccess<Result: Encodable>(_ id: RPCId, _ result: Result) -> Data {
	(try? messageEncoder.encode(SuccessEnvelope(id: id, result: result)))
		?? encodeError(id, RPCError(.internalError, "result could not be encoded"))
}

func encodeError(_ id: RPCId, _ error: RPCError) -> Data {
	// Encoding a fixed, small struct cannot fail; fall back to a literal anyway.
	(try? messageEncoder.encode(ErrorEnvelope(id: id, error: error)))
		?? Data(#"{"error":{"code":-32603,"message":"internal error"},"id":null,"jsonrpc":"2.0"}"#.utf8)
}

/// Reads newline-terminated lines from a file descriptor, never buffering more
/// than `limit` bytes of one line. Oversized lines are reported, then skipped.
final class LineReader {
	enum Line {
		case line(Data)
		case tooLong
	}

	private let fd: Int32
	private let limit: Int
	private var buffer = Data()
	private var discarding = false
	private var chunk = [UInt8](repeating: 0, count: 16 * 1024)

	init(fd: Int32, limit: Int) {
		self.fd = fd
		self.limit = limit
	}

	/// The next line, or nil at end of input (the parent closed the pipe).
	func next() -> Line? {
		while true {
			if let newline = buffer.firstIndex(of: 0x0A) {
				let length = buffer.distance(from: buffer.startIndex, to: newline)
				let line = Data(buffer[buffer.startIndex..<newline])
				buffer.removeSubrange(buffer.startIndex...newline)
				if discarding {
					discarding = false
					continue
				}
				// The newline can arrive in the same read that crosses the limit.
				if length > limit { return .tooLong }
				return .line(line)
			}
			if buffer.count > limit {
				buffer.removeAll(keepingCapacity: true)
				if !discarding {
					discarding = true
					return .tooLong
				}
			}
			let count = read(fd, &chunk, chunk.count)
			if count < 0, errno == EINTR { continue }
			if count <= 0 { return nil }
			buffer.append(contentsOf: chunk[0..<count])
		}
	}
}

private let outputLock = NSLock()

/// Writes one message and a newline to standard output, whole, from any
/// thread: guest events and replies share it. Returns false when the
/// parent has gone away, so the caller can exit instead of writing into a void.
func writeMessage(_ data: Data) -> Bool {
	outputLock.lock()
	defer { outputLock.unlock() }
	var bytes = [UInt8](data)
	bytes.append(0x0A)
	var offset = 0
	while offset < bytes.count {
		let written = bytes[offset...].withUnsafeBytes { write(STDOUT_FILENO, $0.baseAddress, $0.count) }
		if written < 0, errno == EINTR { continue }
		if written <= 0 { return false }
		offset += written
	}
	return true
}
