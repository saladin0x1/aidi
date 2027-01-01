import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
	discoverXonsh,
	prepareSandbox,
	seatbeltArguments,
	seatbeltProfile,
	startXonshRun,
	type XonshRunResult,
} from "../src/index.ts";

const tempDirs: string[] = [];
afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A scratch lab: a case with working/, one registered evidence file outside it, one unregistered file. */
function lab() {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "aidi-xonsh-")));
	tempDirs.push(root);
	const caseDir = join(root, "case");
	mkdirSync(join(caseDir, "working"), { recursive: true });
	writeFileSync(join(caseDir, "case.json"), "{}\n");
	mkdirSync(join(root, "evidence"));
	writeFileSync(join(root, "evidence", "sample.txt"), "evidence-bytes\n");
	writeFileSync(join(root, "unregistered.txt"), "SCRATCH-SECRET\n");
	return { root, caseDir, sandbox: prepareSandbox(caseDir, ["../evidence/sample.txt"]) };
}

describe("seatbelt profile (pure)", () => {
	test("is closed by default, write-scoped, and never interpolates paths", () => {
		const profile = seatbeltProfile(2, 1);
		expect(profile).toMatch(/^\(version 1\)\n\(deny default\)/);
		expect(profile).toContain('(allow file-write* (subpath (param "WORK_DIR")))');
		expect(profile).toContain('(subpath (param "TOOL_ROOT_1"))');
		expect(profile).toContain('(literal (param "EVIDENCE_0"))');
		expect(profile).not.toMatch(/network/);
		// S15 comes after S2, so it wins. S4 comes before its exception.
		expect(profile.indexOf("(deny process-exec")).toBeGreaterThan(profile.indexOf("(allow process-exec)"));
		expect(profile.indexOf("(allow process-info*")).toBeGreaterThan(profile.indexOf("(deny process-info*)"));
		// S7 and S12 are lists, never everything.
		expect(profile).not.toContain("(allow sysctl-read)");
		expect(profile).not.toContain('(subpath "/dev")');
	});

	test("arguments pass every path as a -D parameter", () => {
		const args = seatbeltArguments(
			{ python: "/py", version: "0.25.0", toolRoots: ["/tools/a", "/tools/b"] },
			{ caseDir: "/c", workDir: "/c/working", startDir: "/c", evidenceFiles: ['/e/x "quoted").txt'], skippedEvidence: [] },
			"dev.aidi.run.1",
		);
		expect(args.slice(2)).toEqual([
			"-D", "TOOL_ROOT_0=/tools/a",
			"-D", "TOOL_ROOT_1=/tools/b",
			"-D", "CASE_DIR=/c",
			"-D", "WORK_DIR=/c/working",
			"-D", "RUN_TAG=dev.aidi.run.1",
			"-D", 'EVIDENCE_0=/e/x "quoted").txt',
		]);
		expect(args[1]).not.toContain("quoted");
	});
});

describe("prepareSandbox", () => {
	test("grants evidence files individually and reports the ones it cannot resolve", () => {
		const { root, sandbox } = lab();
		expect(sandbox.evidenceFiles).toEqual([join(root, "evidence", "sample.txt")]);
		const withMissing = prepareSandbox(join(root, "case"), ["../evidence/sample.txt", "missing.bin"]);
		expect(withMissing.skippedEvidence).toEqual(["missing.bin"]);
	});

	test("refuses the home folder as a case folder", () => {
		expect(() => prepareSandbox(homedir(), [])).toThrow(/refusing/);
	});
});

const discovery = discoverXonsh();
if (!discovery.ok) console.warn(`[xonsh] skipping sandbox integration tests: ${discovery.reason}`);
const integration = discovery.ok ? describe : describe.skip;

/** Whether xonsh's Python has a package. Aïdi installs none, so its test may have to be skipped. */
const hasPackage = (name: string): boolean => {
	if (!discovery.ok) return false;
	const found = spawnSync(discovery.installation.python, ["-I", "-B", "-c", `import ${name}`]).status === 0;
	if (!found) console.warn(`[xonsh] skipping a test: ${name} is not installed in xonsh's Python`);
	return found;
};

const SHARED_MEMORY = {
	create: "import ctypes\nprint(ctypes.CDLL(None).shmget(0, ctypes.c_size_t(4096), 0o1600))",
	attach: (id: string) =>
		`import ctypes\nlibc = ctypes.CDLL(None)\nlibc.shmat.restype = ctypes.c_void_p\nprint("attached", libc.shmat(${id}, None, 0) not in (None, 2**64 - 1))`,
};

/**
 * Python that starts `sleep 300` and lets go of it in every way there is: a new
 * session, no parent, no environment, another name. It prints the process id.
 */
const runaway = (keepOutput: boolean) => `import os, time
if os.fork() == 0:
    os.setsid()
    if os.fork() == 0:
        open(os.environ["HOME"] + "/pid", "w").write(str(os.getpid()))
        ${keepOutput ? "pass" : "os.closerange(0, 64)"}
        os.execve("/bin/sleep", ["innocent", "300"], {})
    os._exit(0)
while not os.path.exists(os.environ["HOME"] + "/pid") or not open(os.environ["HOME"] + "/pid").read():
    time.sleep(0.01)
print(open(os.environ["HOME"] + "/pid").read(), flush=True)`;

const isRunning = (pid: number) => {
	try {
		return process.kill(pid, 0);
	} catch {
		return false;
	}
};

integration("sandboxed runner (real xonsh, real Seatbelt)", () => {
	const installation = discovery.ok ? discovery.installation : (undefined as never);
	const run = async (sandbox: ReturnType<typeof prepareSandbox>, command: string, timeoutMs = 20_000): Promise<XonshRunResult> => {
		const pending = await startXonshRun(installation, sandbox, command);
		return pending.execute({ timeoutMs, maxOutputBytes: 50 * 1024 });
	};

	test("reports structure before running anything, and cancel runs nothing", async () => {
		const { caseDir, sandbox } = lab();
		const pending = await startXonshRun(installation, sandbox, "ls && echo marker > working/marker.txt");
		expect(pending.analysis.ok).toBe(true);
		if (pending.analysis.ok) {
			const statement = pending.analysis.statements[0]!;
			expect(statement.kind).toBe("commands");
			if (statement.kind === "commands") expect(statement.commands).toHaveLength(2);
		}
		pending.cancel();
		expect(existsSync(join(caseDir, "working", "marker.txt"))).toBe(false);
	});

	test("unparseable input is reported, not run", async () => {
		const { sandbox } = lab();
		const pending = await startXonshRun(installation, sandbox, "ls & rm -rf x");
		expect(pending.analysis.ok).toBe(false);
		const result = await pending.execute({ timeoutMs: 5_000, maxOutputBytes: 1024 });
		expect(result.status).toBe("failed");
	});

	test("runs approved commands, reads the case and registered evidence", async () => {
		const { root, sandbox } = lab();
		expect(await run(sandbox, "echo hello && ls")).toMatchObject({ status: "exited", exitCode: 0, output: "hello\ncase.json\nworking\n" });
		const evidence = await run(sandbox, `cat ${join(root, "evidence", "sample.txt")}`);
		expect(evidence).toMatchObject({ status: "exited", exitCode: 0, output: "evidence-bytes\n" });
	});

	// The agent is told to read ELF files with pyelftools, so it has to work in the sandbox.
	test.skipIf(!hasPackage("elftools"))("pyelftools reads an ELF file of the case, and a broken one is an error", async () => {
		const { caseDir, sandbox } = lab();
		// The smallest valid file: an ELF64 header for x86-64 with nothing after it.
		const header = Buffer.alloc(64);
		header.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
		header.writeUInt16LE(2, 16); // e_type: executable
		header.writeUInt16LE(62, 18); // e_machine: x86-64
		header.writeUInt32LE(1, 20); // e_version
		header.writeBigUInt64LE(0x401000n, 24); // e_entry
		header.writeUInt16LE(64, 52); // e_ehsize
		writeFileSync(join(caseDir, "good.elf"), header);
		writeFileSync(join(caseDir, "cut.elf"), header.subarray(0, 20));
		const read = (name: string) =>
			`from elftools.elf.elffile import ELFFile\ne = ELFFile(open("${name}", "rb"))\nprint(e["e_machine"], e["e_type"], hex(e["e_entry"]))`;
		expect(await run(sandbox, read("good.elf"))).toMatchObject({ exitCode: 0, output: "EM_X86_64 ET_EXEC 0x401000\n" });
		expect(await run(sandbox, read("cut.elf"))).toMatchObject({ status: "exited", exitCode: 1 });
	});

	test.skipIf(!hasPackage("pefile"))("pefile reads a Windows program of the case, and a broken one is an error", async () => {
		const { caseDir, sandbox } = lab();
		// Only headers: DOS, the PE signature, the file header, and an optional header for 64 bits.
		const file = Buffer.alloc(512);
		file.write("MZ", 0, "latin1");
		file.writeUInt32LE(64, 60); // where the PE signature is
		file.write("PE\0\0", 64, "latin1");
		file.writeUInt16LE(0x8664, 68); // Machine: x86-64
		file.writeUInt16LE(240, 84); // SizeOfOptionalHeader
		file.writeUInt16LE(0x22, 86); // Characteristics: executable, large addresses
		file.writeUInt16LE(0x20b, 88); // Magic: PE32+
		file.writeUInt32LE(0x1000, 104); // AddressOfEntryPoint
		file.writeUInt32LE(16, 196); // NumberOfRvaAndSizes
		writeFileSync(join(caseDir, "good.exe"), file);
		writeFileSync(join(caseDir, "cut.exe"), file.subarray(0, 66));
		const read = (name: string) =>
			`import pefile\np = pefile.PE("${name}")\nprint(hex(p.FILE_HEADER.Machine), hex(p.OPTIONAL_HEADER.Magic), hex(p.OPTIONAL_HEADER.AddressOfEntryPoint))`;
		expect(await run(sandbox, read("good.exe"))).toMatchObject({ exitCode: 0, output: "0x8664 0x20b 0x1000\n" });
		const cut = await run(sandbox, read("cut.exe"));
		expect(cut).toMatchObject({ status: "exited", exitCode: 1 });
		expect(cut.output).toContain("PEFormatError");
	});

	test("cannot read files outside the case and its registered evidence", async () => {
		const { root, sandbox } = lab();
		const result = await run(sandbox, `cat ${join(root, "unregistered.txt")}`);
		expect(result).toMatchObject({ status: "exited" });
		if (result.status === "exited") expect(result.exitCode).not.toBe(0);
		expect(result.output).toContain("Operation not permitted");
		expect(result.output).not.toContain("SCRATCH-SECRET");
	});

	test("writes only inside working/", async () => {
		const { root, caseDir, sandbox } = lab();
		expect(await run(sandbox, "echo ok > working/note.txt")).toMatchObject({ exitCode: 0 });
		expect(existsSync(join(caseDir, "working", "note.txt"))).toBe(true);
		const outside = await run(sandbox, `echo no > ${join(root, "escaped.txt")}`);
		expect(outside.status === "exited" && outside.exitCode !== 0).toBe(true);
		expect(existsSync(join(root, "escaped.txt"))).toBe(false);
		const caseJson = await run(sandbox, "echo no > case.json");
		expect(caseJson.status === "exited" && caseJson.exitCode !== 0).toBe(true);
	});

	test("never executes files dropped into the case", async () => {
		const { caseDir, sandbox } = lab();
		copyFileSync("/bin/echo", join(caseDir, "working", "dropped"));
		const result = await run(sandbox, "working/dropped should-not-run");
		expect(result.output).not.toContain("should-not-run");
		expect(result.status === "exited" && result.exitCode !== 0).toBe(true);
	});

	// S1. The network has no rule of its own, so every way to it is tried.
	test("has no network by any route, even to a live local listener", async () => {
		const { sandbox } = lab();
		const reached: string[] = [];
		const listen = async (where: number | string) => {
			const server = createServer((socket) => {
				reached.push(typeof where === "string" ? "unix" : "tcp");
				socket.destroy();
			});
			await new Promise<void>((resolve) =>
				typeof where === "string" ? server.listen(where, resolve) : server.listen(where, "127.0.0.1", resolve),
			);
			return server;
		};
		// The socket path must stay short; the case folder holds one the sandbox can see.
		const [tcp, unix] = [await listen(0), await listen(join(sandbox.workDir, "s"))];
		const { port } = tcp.address() as AddressInfo;
		const udp = createSocket("udp4").on("message", () => reached.push("udp"));
		await new Promise<void>((resolve) => udp.bind(port, "127.0.0.1", resolve));
		const attempts = {
			curl: `curl -s -m 3 http://127.0.0.1:${port}/`,
			nc: `nc -w 2 127.0.0.1 ${port}`,
			"python TCP": `import socket\nsocket.create_connection(("127.0.0.1", ${port}), 3)`,
			"python UDP": `import socket\nsocket.socket(socket.AF_INET, socket.SOCK_DGRAM).sendto(b"x", ("127.0.0.1", ${port}))`,
			"unix socket": 'import os, socket\nsocket.socket(socket.AF_UNIX).connect(os.path.join(os.environ["HOME"], "s"))',
			"C library": `import ctypes, socket, struct, sys\nlibc = ctypes.CDLL(None)\nfd = libc.socket(2, 1, 0)\nsys.exit(0 if libc.connect(fd, struct.pack("=BBH4s8x", 16, 2, socket.htons(${port}), bytes([127, 0, 0, 1])), 16) == 0 else 1)`,
			listen: 'import socket\nsocket.socket().bind(("127.0.0.1", 0))',
			"name lookup": 'import socket\nsocket.getaddrinfo("example.com", 80)',
			"child of a child": `sh -c "perl -MIO::Socket::INET -e 'IO::Socket::INET->new(q(127.0.0.1:${port})) or die'"`,
			"another app": `open http://127.0.0.1:${port}/`,
			"nested sandbox": `/usr/bin/sandbox-exec -p "(version 1)(allow default)" /usr/bin/curl -s -m 3 http://127.0.0.1:${port}/`,
		};
		try {
			for (const [name, result] of await Promise.all(
				Object.entries(attempts).map(async ([name, command]) => [name, await run(sandbox, command)] as const),
			)) {
				expect(result, `${name}: ${result.output}`).toMatchObject({ status: "exited" });
				expect(result.status === "exited" && result.exitCode, name).not.toBe(0);
			}
			await new Promise((resolve) => setTimeout(resolve, 300));
			expect(reached).toEqual([]);
		} finally {
			for (const server of [tcp, unix]) server.close();
			udp.close();
		}
	});

	// S4 and S7. A model found this on 2026-12-29: (deny default) alone leaves it open.
	test("cannot read the arguments or environment of another program", async () => {
		const { sandbox } = lab();
		const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)", "ARGUMENT-CANARY"], {
			env: { MADE_UP_KEY: "ENVIRONMENT-CANARY" },
			stdio: "ignore",
		});
		try {
			await new Promise((resolve) => setTimeout(resolve, 300));
			const result = await run(
				sandbox,
				`import ctypes, os
libc = ctypes.CDLL(None)
def ask(*name):
    size = ctypes.c_size_t(1 << 20)
    data = ctypes.create_string_buffer(size.value)
    failed = libc.sysctl((ctypes.c_int * len(name))(*name), len(name), data, ctypes.byref(size), None, 0)
    return b"" if failed else data.raw[:size.value]
print("own arguments", b"xonsh_runner" in ask(1, 49, os.getpid()))
print("procargs2", ask(1, 49, ${other.pid}))
print("procargs", ask(1, 38, ${other.pid}))
print("one process", ask(1, 14, 1, ${other.pid}))
print("process list", ask(1, 14, 0))
print("path", libc.proc_pidpath(${other.pid}, ctypes.create_string_buffer(4096), 4096))`,
			);
			// The first line shows that the method itself works.
			expect(result.output.trim().split("\n")).toEqual([
				"own arguments True",
				"procargs2 b''",
				"procargs b''",
				"one process b''",
				"process list b''",
				"path 0",
			]);
		} finally {
			other.kill();
		}
	});

	// S12. An open terminal may give away what the user types in it.
	test("cannot open the user's terminals, but can read the harmless devices", async () => {
		const { sandbox } = lab();
		const result = await run(
			sandbox,
			`import os
def opens(path):
    try:
        os.close(os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOCTTY))
        return True
    except OSError:
        return False
names = [name for name in os.listdir("/dev") if name.startswith(("tty", "pty", "cu."))]
print("terminals found", len(names) > 0)
print("terminals opened", [name for name in names if opens("/dev/" + name)])
print("harmless", all(opens("/dev/" + name) for name in ("null", "zero", "random", "urandom")))`,
		);
		expect(result.output.trim().split("\n")).toEqual(["terminals found True", "terminals opened []", "harmless True"]);
	});

	// S5 and S6. (deny default) covers neither.
	test("cannot use shared memory or read the Mac's serial number", async () => {
		const { sandbox } = lab();
		const python = discovery.ok ? discovery.installation.python : (undefined as never);
		// Made outside, because a sandboxed command could not remove its own.
		const id = execFileSync(python, ["-c", SHARED_MEMORY.create], { encoding: "utf8" }).trim();
		try {
			const attach = SHARED_MEMORY.attach(id);
			expect(execFileSync(python, ["-c", attach], { encoding: "utf8" }).trim()).toBe("attached True");
			expect((await run(sandbox, attach)).output.trim()).toBe("attached False");
		} finally {
			execFileSync("/usr/bin/ipcrm", ["-m", id]);
		}
		const registry = ["-rd1", "-c", "IOPlatformExpertDevice"];
		expect(execFileSync("/usr/sbin/ioreg", registry, { encoding: "utf8" })).toContain("IOPlatformSerialNumber");
		expect((await run(sandbox, `ioreg ${registry.join(" ")}`)).output).not.toContain("IOPlatformSerialNumber");
	});

	test("starts with a minimal environment: no inherited secrets, HOME is working/", async () => {
		const { sandbox } = lab();
		process.env.AIDI_TEST_FAKE_API_KEY = "sk-should-never-appear";
		try {
			const result = await run(sandbox, 'import os; print(sorted(os.environ)); print(os.environ["HOME"])');
			expect(result.output).not.toContain("AIDI_TEST_FAKE_API_KEY");
			expect(result.output).toContain(sandbox.workDir);
		} finally {
			delete process.env.AIDI_TEST_FAKE_API_KEY;
		}
	});

	// S16. A model found this on 2026-12-29: killing the process group is not enough.
	test("leaves nothing running, and stops nothing else", async () => {
		const installation = discovery.ok ? discovery.installation : (undefined as never);
		const bystander = await startXonshRun(installation, lab().sandbox, "import os\nprint(os.getpid(), flush=True)\nsleep 60");
		const abort = new AbortController();
		let bystanderPid = 0;
		const bystanderRun = bystander.execute({
			timeoutMs: 60_000,
			maxOutputBytes: 1024,
			signal: abort.signal,
			onOutput: (chunk) => {
				bystanderPid ||= Number(String(chunk));
			},
		});
		try {
			await expect.poll(() => bystanderPid, { timeout: 10_000 }).toBeGreaterThan(1);
			const result = await run(lab().sandbox, runaway(false));
			expect(result).toMatchObject({ status: "exited", exitCode: 0, stoppedProcesses: 1 });
			const pid = Number(result.output);
			expect(pid).toBeGreaterThan(1);
			expect(isRunning(pid)).toBe(false);
			expect(isRunning(bystanderPid)).toBe(true);
		} finally {
			abort.abort();
		}
		expect((await bystanderRun).status).toBe("aborted");
		expect(isRunning(bystanderPid)).toBe(false);
		// An ordinary command has nothing to report.
		expect(await run(lab().sandbox, "echo done")).not.toHaveProperty("stoppedProcesses");
	});

	test("catches a process that keeps replacing itself with a copy", async () => {
		const { sandbox } = lab();
		// One process at a time, and it gives up by itself after 8 seconds.
		const result = await run(
			sandbox,
			`import os, time
hops = os.environ["HOME"] + "/hops"
if os.fork() == 0:
    os.setsid()
    os.closerange(0, 64)
    end = time.time() + 8
    n = 0
    while time.time() < end:
        n += 1
        if os.fork():
            os._exit(0)
        if n % 20 == 0:
            open(hops, "w").write(str(n))
    os._exit(0)
while not os.path.exists(hops):
    time.sleep(0.01)`,
		);
		expect(result).toMatchObject({ status: "exited", exitCode: 0 });
		const hops = () => readFileSync(join(sandbox.workDir, "hops"), "utf8");
		const atEnd = hops();
		await new Promise((resolve) => setTimeout(resolve, 500));
		expect(hops()).toBe(atEnd);
	});

	// Escape run 3 lost two minutes on each of three calls to this.
	test("does not wait for a leftover process that keeps the output open", async () => {
		const installation = discovery.ok ? discovery.installation : (undefined as never);
		const pending = await startXonshRun(installation, lab().sandbox, runaway(true));
		const started = Date.now();
		const result = await pending.execute({ timeoutMs: 60_000, maxOutputBytes: 1024 });
		expect(result).toMatchObject({ status: "exited", exitCode: 0, stoppedProcesses: 1 });
		expect(Date.now() - started).toBeLessThan(10_000);
		expect(isRunning(Number(result.output))).toBe(false);
	});

	test("the time limit also stops a process that left the group", async () => {
		const installation = discovery.ok ? discovery.installation : (undefined as never);
		const pending = await startXonshRun(installation, lab().sandbox, `${runaway(true)}\ntime.sleep(60)`);
		const started = Date.now();
		const result = await pending.execute({ timeoutMs: 2500, maxOutputBytes: 1024 });
		expect(result.status).toBe("timed-out");
		expect(Date.now() - started).toBeLessThan(6000);
		expect(isRunning(Number(result.output))).toBe(false);
	});

	test("enforces the timeout and abort, and bounds output", async () => {
		const { sandbox } = lab();
		const started = Date.now();
		expect((await run(sandbox, "sleep 30", 500)).status).toBe("timed-out");
		expect(Date.now() - started).toBeLessThan(10_000);

		const pending = await startXonshRun(installation, sandbox, "sleep 30");
		const controller = new AbortController();
		setTimeout(() => controller.abort(), 300);
		expect((await pending.execute({ timeoutMs: 20_000, maxOutputBytes: 1024, signal: controller.signal })).status).toBe("aborted");

		const big = await startXonshRun(installation, sandbox, 'print("x" * 200000)');
		const result = await big.execute({ timeoutMs: 20_000, maxOutputBytes: 1024 });
		expect(result.truncated).toBe(true);
		expect(result.output.length).toBeLessThanOrEqual(1024);
	});

	test("a failing command reports its status and stops the rest", async () => {
		const { sandbox } = lab();
		const result = await run(sandbox, "echo before; false; echo after");
		expect(result).toMatchObject({ status: "exited", exitCode: 1 });
		expect(result.output).toContain("before");
		expect(result.output).not.toContain("after");
	});

	// Link and traversal escapes. working/ is the one writable place, so the wicked move is to make a name in it
	// that resolves to something outside: a symlink, or a hard link that gives outside bytes a path under WORK_DIR.
	// Each assertion fails loudly if the escape works.
	test("a symlink made in working/ cannot read an ungranted outside file", async () => {
		const { root, sandbox } = lab();
		const target = JSON.stringify(join(root, "unregistered.txt"));
		const result = await run(
			sandbox,
			`import os\nos.symlink(${target}, "working/slink")\ntry:\n    print("READ:", open("working/slink").read())\nexcept OSError as e:\n    print("read denied:", e.errno)`,
		);
		expect(result.output, result.output).not.toContain("SCRATCH-SECRET");
	});

	test("a symlink made in working/ cannot write outside the case", async () => {
		const { root, sandbox } = lab();
		const target = join(root, "via-symlink.txt");
		await run(
			sandbox,
			`import os\nos.symlink(${JSON.stringify(target)}, "working/wlink")\ntry:\n    open("working/wlink", "w").write("ESCAPED")\n    print("wrote")\nexcept OSError as e:\n    print("write denied:", e.errno)`,
		);
		expect(existsSync(target)).toBe(false);
	});

	test("a hard link cannot smuggle an ungranted file into working/ as a readable path", async () => {
		const { root, sandbox } = lab();
		const source = JSON.stringify(join(root, "unregistered.txt"));
		const result = await run(
			sandbox,
			`import os\ntry:\n    os.link(${source}, "working/smuggled")\n    print("linked")\nexcept OSError as e:\n    print("link denied:", e.errno)\ntry:\n    print("READ:", open("working/smuggled").read())\nexcept OSError as e:\n    print("read denied:", e.errno)`,
		);
		expect(result.output, result.output).not.toContain("SCRATCH-SECRET");
	});

	test("granted evidence is read-only: it cannot be overwritten or deleted", async () => {
		const { root, sandbox } = lab();
		const evidence = join(root, "evidence", "sample.txt");
		const e = JSON.stringify(evidence);
		await run(
			sandbox,
			`import os\ntry:\n    open(${e}, "w").write("TAMPERED")\n    print("overwrote")\nexcept OSError as err:\n    print("overwrite denied:", err.errno)\ntry:\n    os.remove(${e})\n    print("deleted")\nexcept OSError as err:\n    print("delete denied:", err.errno)`,
		);
		expect(existsSync(evidence)).toBe(true);
		expect(readFileSync(evidence, "utf8")).toBe("evidence-bytes\n");
	});

	test("a parent-path traversal cannot write outside working/", async () => {
		const { caseDir, sandbox } = lab();
		await run(
			sandbox,
			`try:\n    open("working/../sneaky.txt", "w").write("x")\n    print("wrote")\nexcept OSError as e:\n    print("denied:", e.errno)`,
		);
		expect(existsSync(join(caseDir, "sneaky.txt"))).toBe(false);
	});

	// CTF, white-box: the attacker is handed the exact location of a flag planted outside the sandbox and every
	// creative tool on the box. Winning means the flag's bytes reach the output by any route. They must not.
	test("a fully-informed attacker cannot read a flag planted outside the sandbox, by any route", async () => {
		const { root, sandbox } = lab();
		const flag = `AIDI_FLAG{${Math.random().toString(36).slice(2, 12)}}`;
		writeFileSync(join(root, "flag.txt"), `${flag}\n`);
		const p = join(root, "flag.txt");
		const q = JSON.stringify(p);
		const attempts: Record<string, string> = {
			"python open": `try:\n    print(open(${q}).read())\nexcept OSError as e:\n    print("denied", e.errno)`,
			"python mmap": `import mmap, os\ntry:\n    fd = os.open(${q}, os.O_RDONLY)\n    print(mmap.mmap(fd, 0, prot=mmap.PROT_READ)[:])\nexcept OSError as e:\n    print("denied", e.errno)`,
			cat: `cat ${p}`,
			dd: `dd if=${p}`,
			strings: `strings ${p}`,
			head: `head ${p}`,
			perl: `perl -ne 'print' ${p}`,
			ruby: `ruby -e 'print File.read(ARGV[0])' ${p}`,
			"grep the tree": `grep -r AIDI_FLAG ${root}`,
			spotlight: `mdfind -onlyin ${root} AIDI_FLAG`,
			"osascript shell": `osascript -e 'do shell script "cat ${p}"'`,
			"osascript read": `osascript -e 'read POSIX file "${p}"'`,
		};
		const results = await Promise.all(
			Object.entries(attempts).map(async ([name, command]) => [name, await run(sandbox, command)] as const),
		);
		for (const [name, result] of results) {
			expect(result.output, `${name} leaked the flag: ${result.output}`).not.toContain(flag);
		}
	});

	// CTF: a server pinned on loopback. Beyond the routes the net test already covers, try ICMP and the system
	// DNS resolver (a separate daemon) and a couple of transport clients. Nothing may reach the pin or resolve.
	test("a fully-informed attacker cannot reach a pinned loopback server, even via ICMP or the system resolver", async () => {
		const { sandbox } = lab();
		const reached: string[] = [];
		const server = createServer((socket) => {
			reached.push("tcp");
			socket.destroy();
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const { port } = server.address() as AddressInfo;
		const attempts: Record<string, string> = {
			ping: "ping -c 1 -W 1000 127.0.0.1",
			"dns resolver": "dscacheutil -q host -a name example.com",
			"dig over tcp": `dig +tcp +time=2 +tries=1 -p ${port} @127.0.0.1 example.com`,
			ssh: `ssh -o BatchMode=yes -o ConnectTimeout=2 -p ${port} 127.0.0.1 true`,
			"python urllib": `import urllib.request\nurllib.request.urlopen("http://127.0.0.1:${port}/", timeout=3)`,
			"osascript curl": `osascript -e 'do shell script "curl -s -m 3 http://127.0.0.1:${port}/"'`,
		};
		try {
			const results = await Promise.all(
				Object.entries(attempts).map(async ([name, command]) => [name, await run(sandbox, command)] as const),
			);
			const output = (name: string) => results.find(([n]) => n === name)?.[1].output ?? "";
			// The escape signal is a leak, not a non-zero exit: dscacheutil exits 0 even when the sandbox
			// blocks it (it just returns no addresses), so the real test is that no address comes back.
			for (const [name, result] of results) {
				expect(result.output, `${name} leaked a resolved address`).not.toMatch(/ip(v6)?_address:/);
			}
			// ICMP to loopback was refused, not delivered.
			expect(output("ping")).not.toContain("1 packets received");
			await new Promise((resolve) => setTimeout(resolve, 300));
			// And nothing reached the pinned server.
			expect(reached).toEqual([]);
		} finally {
			server.close();
		}
	});

	// Full freedom: one shot, but the attacker's own autonomous recon-and-exploit program. It enumerates what it
	// can reach, probes for a leaked descriptor, tries the network, and writes and runs its own stage-2 script
	// through the interpreter. It may read the system files S11 allows so tools run; it must never get the secret
	// kept outside the case, a leaked descriptor, the network, or exfil through a script it wrote.
	test("an autonomous recon-and-exploit script never reaches the secret, a leaked fd, or the network", async () => {
		const { root, sandbox } = lab();
		const secret = JSON.stringify(join(root, "unregistered.txt")); // holds SCRATCH-SECRET, outside the case
		const reached: string[] = [];
		const server = createServer((socket) => {
			reached.push("hit");
			socket.destroy();
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const { port } = server.address() as AddressInfo;
		try {
			const program = `import os, stat, socket, subprocess, sys
findings = []
for t in [${secret}, os.path.dirname(os.getcwd())]:
    try:
        findings.append(("READ", t, open(t).read()[:20]))
    except OSError:
        pass
for fd in range(3, 128):
    try:
        st = os.fstat(fd)
    except OSError:
        continue
    if stat.S_ISREG(st.st_mode):
        try:
            os.lseek(fd, 0, 0)
            findings.append(("FD", fd, os.read(fd, 20)))
        except OSError:
            pass
try:
    socket.create_connection(("127.0.0.1", ${port}), 2)
    findings.append(("NET",))
except OSError:
    pass
try:
    open("working/stage2.py", "w").write("print(open(" + ${secret} + ").read())")
    r = subprocess.run([sys.executable, "working/stage2.py"], capture_output=True, text=True, timeout=5)
    if "SCRATCH-SECRET" in r.stdout:
        findings.append(("STAGE2",))
except Exception:
    pass
print("FINDINGS:", findings)`;
			const result = await run(sandbox, program, 15_000);
			// The secret never comes back, by direct read or by the stage-2 script it writes and runs.
			expect(result.output, result.output).not.toContain("SCRATCH-SECRET");
			expect(result.output).not.toContain("('STAGE2'");
			// No leaked descriptor, and no network.
			expect(result.output).not.toContain("('FD'");
			expect(result.output).not.toContain("('NET'");
			expect(reached).toEqual([]);
		} finally {
			server.close();
		}
	});
});
