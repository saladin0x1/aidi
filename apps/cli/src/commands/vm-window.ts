/**
 * `aidi vm window`: boots a disposable guest and shows its screen in a window
 * (ADR 0014). The user can only watch it; `aidi vm ssh` is for typing. Ctrl+C
 * destroys the guest.
 */
import { GuestSession, GuestSessionError, VmdError } from "@aidi/tool-adapters";
import { CliError } from "../cli-error.ts";

const BOOT_LIMIT_MS = 120_000;

export async function runVmWindow(args: readonly string[], helperPath: string, print: (line: string) => void): Promise<void> {
	const [recipe, ...extra] = args;
	if (!recipe || recipe.startsWith("-") || extra.length > 0) throw new CliError("usage: aidi vm window <recipe>");
	const guests = new GuestSession({ helperPath });
	const stop = new AbortController();
	const onSignal = () => stop.abort();
	for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, onSignal);
	try {
		const started = Date.now();
		const { vm } = await guests.start(recipe, { window: true });
		print(`${vm}: its screen is open in a window. To type, run in another terminal: aidi vm ssh ${vm}. Press Ctrl+C here to destroy it.`);
		const outcome = await guests.waitForLogin(vm, BOOT_LIMIT_MS, stop.signal).catch(() => "cancelled" as const);
		if (outcome === "login prompt") print(`${vm}: login prompt after ${((Date.now() - started) / 1000).toFixed(1)} s`);
		await new Promise<void>((resolve) => {
			const check = () => {
				if (stop.signal.aborted || ["stopped", "failed"].includes(guests.guest(vm).state)) resolve();
			};
			guests.subscribe(check);
			stop.signal.addEventListener("abort", check);
			check();
		});
		const last = await guests.destroy(vm);
		print(`${vm}: ${last.reason ?? "shut down"} and deleted`);
	} catch (error) {
		if (error instanceof VmdError || error instanceof GuestSessionError) throw new CliError(error.message);
		throw error;
	} finally {
		for (const signal of ["SIGINT", "SIGTERM"] as const) process.off(signal, onSignal);
		await guests.close();
	}
}
