/**
 * `aidi vm boot-check`: boots disposable guests one after another, waits for
 * each login prompt in the console log, and destroys them. It is the
 * acceptance check for the boot path (apps/vmd/README.md, milestone M2).
 */
import { GuestSession, GuestSessionError, VmdError } from "@aidi/tool-adapters";
import { CliError } from "../cli-error.ts";

const BOOT_LIMIT_MS = 120_000;

export async function runVmBootCheck(args: readonly string[], helperPath: string, print: (line: string) => void): Promise<void> {
	const [recipe, flag, value, ...extra] = args;
	const times = flag === undefined ? 1 : Number(value);
	if (!recipe || recipe.startsWith("-") || (flag !== undefined && flag !== "--count") || extra.length > 0 || !Number.isInteger(times) || times < 1 || times > 20) {
		throw new CliError("usage: aidi vm boot-check <recipe> [--count <1 to 20>]");
	}
	const guests = new GuestSession({ helperPath });
	try {
		for (let run = 1; run <= times; run++) {
			const started = Date.now();
			const { vm } = await guests.start(recipe);
			let console = "";
			let offset = 0;
			while (!/ login: *$/m.test(console)) {
				const left = started + BOOT_LIMIT_MS - Date.now();
				if (left <= 0) throw new CliError(`${vm} showed no login prompt within ${BOOT_LIMIT_MS / 1000} s`);
				const log = await guests.log(vm, offset, left);
				console = (console + log.text).slice(-4096);
				offset = log.nextOffset;
				if (log.state === "stopped" || log.state === "failed") {
					throw new CliError(`${vm} ended before its login prompt: ${log.state} ${guests.guest(vm).reason ?? ""}`);
				}
			}
			const booted = Date.now();
			const last = await guests.destroy(vm);
			const seconds = (ms: number) => (ms / 1000).toFixed(1);
			print(`${run}/${times} ${vm}: login prompt after ${seconds(booted - started)} s, ${last.reason ?? "shut down cleanly"} and deleted in ${seconds(Date.now() - booted)} s`);
		}
	} catch (error) {
		if (error instanceof VmdError || error instanceof GuestSessionError) throw new CliError(error.message);
		throw error;
	} finally {
		await guests.close();
	}
}
