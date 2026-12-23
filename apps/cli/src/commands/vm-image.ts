/**
 * `aidi vm image …`: bakes golden images from the recipes in `images/`
 * (ADR 0006, decisions 7 and 11). It starts no virtual machine and touches no
 * case; each image's manifest is its provenance record.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
	ensureGoldenImage,
	ensurePreparedImage,
	type GoldenImage,
	GoldenImageError,
	type GuestArch,
	listGoldenImages,
	parseImageRecipe,
	VmdError,
} from "@aidi/tool-adapters";
import { CliError } from "../cli-error.ts";
import { CLI_VERSION } from "../version.ts";

export interface VmImageDirs {
	readonly recipesDir: string;
	/** Aïdi's home, normally `~/.aidi`. */
	readonly homeDir: string;
	readonly helperPath: string;
}

function describe({ manifest, diskPath }: GoldenImage): string {
	return [
		`${manifest.recipe} ${manifest.release} ${manifest.arch}${manifest.prepared ? "" : " (stock, slow first boot; bake again to prepare it)"}`,
		`  disk     ${diskPath}`,
		`  sha256   ${manifest.disk.sha256}`,
		`  source   ${manifest.source.url} (${manifest.source.obtained})`,
		`  baked    ${manifest.bakedAt}`,
	].join("\n");
}

function hostArch(): GuestArch {
	if (process.arch === "x64") return "x86_64";
	if (process.arch === "arm64") return "arm64";
	throw new CliError(`unsupported host architecture: ${process.arch}`);
}

function loadRecipe(recipesDir: string, name: string) {
	const known = existsSync(recipesDir)
		? readdirSync(recipesDir).filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -5)).sort()
		: [];
	if (!known.includes(name)) throw new CliError(`unknown recipe: ${name} (available: ${known.join(", ") || "none"})`);
	let value: unknown;
	try {
		value = JSON.parse(readFileSync(join(recipesDir, `${name}.json`), "utf8"));
	} catch {
		throw new CliError(`recipe ${name} is not valid JSON`);
	}
	const recipe = parseImageRecipe(value);
	if (recipe.name !== name) throw new CliError(`recipe ${name}.json names itself ${recipe.name}`);
	return recipe;
}

/** Runs one `aidi vm image` command and returns what to print. Progress goes to `onStep`. */
export async function runVmImage(args: readonly string[], dirs: VmImageDirs, onStep: (step: string) => void): Promise<string> {
	const [command, ...rest] = args;
	try {
		if (command === "list" && rest.length === 0) {
			const images = await listGoldenImages(join(dirs.homeDir, "images"));
			const prepared = new Set(images.map(({ manifest }) => manifest.prepared?.fromDisk));
			const shown = images.filter(({ manifest }) => !prepared.has(manifest.disk.sha256));
			return shown.length > 0 ? shown.map(describe).join("\n\n") : "no golden images baked yet";
		}
		if (command === "bake") {
			let name: string | undefined;
			let from: string | undefined;
			let allowNetwork = false;
			for (let i = 0; i < rest.length; i++) {
				const token = rest[i] as string;
				if (token === "--allow-network") allowNetwork = true;
				else if (token === "--from") {
					from = rest[++i];
					if (!from) throw new CliError("--from needs a path");
				} else if (token.startsWith("-") || name !== undefined) throw new CliError(`unexpected argument: ${token}`);
				else name = token;
			}
			if (!name) throw new CliError("usage: aidi vm image bake <recipe> [--allow-network | --from <path>]");
			if (from && allowNetwork) throw new CliError("--from and --allow-network cannot be combined");
			if (!existsSync(dirs.helperPath)) throw new CliError(`aidi-vmd is not built: ${dirs.helperPath} (run scripts/build-vmd.zsh)`);
			const stock = await ensureGoldenImage(loadRecipe(dirs.recipesDir, name), {
				storeDir: join(dirs.homeDir, "images"),
				arch: hostArch(),
				source: from ? { kind: "local-file", path: resolve(from) } : { kind: "download", allowed: allowNetwork },
				aidiVersion: CLI_VERSION,
				onStep,
			});
			const image = await ensurePreparedImage(stock, { homeDir: dirs.homeDir, helperPath: dirs.helperPath, onStep });
			return `${image.reused ? "already baked" : "baked"}: ${describe(image)}`;
		}
	} catch (error) {
		if (error instanceof VmdError) throw new CliError(`aidi-vmd ${error.stage} error: ${error.message}`);
		if (error instanceof GoldenImageError) {
			const hint = error.code === "network-not-allowed" ? "\nallow it with --allow-network, or use a local copy with --from <path>" : "";
			throw new CliError(`${error.message}${hint}`);
		}
		if (error instanceof Error && "code" in error && "path" in error) throw new CliError(error.message);
		throw error;
	}
	throw new CliError("usage: aidi vm image bake <recipe> [--allow-network | --from <path>] | aidi vm image list");
}
