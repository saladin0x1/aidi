/** Atomic report file writer, kept separate for testability. */
import { renameSync, writeFileSync } from "node:fs";

export function writeReportFile(target: string, content: string): void {
	const temp = `${target}.tmp`;
	writeFileSync(temp, content, { encoding: "utf8" });
	renameSync(temp, target);
}
