import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { builtInExtensions, requiredExtensions } from "../src/extensions/index.ts";

test("the permission gate and VM features load even when extensions are turned off", async () => {
	const dir = mkdtempSync(join(tmpdir(), "aidi-required-"));
	try {
		const loader = new DefaultResourceLoader({
			cwd: dir,
			agentDir: dir,
			noExtensions: true,
			extensionFactories: [...requiredExtensions, ...builtInExtensions],
		});
		await loader.reload();
		const { extensions, errors } = loader.getExtensions();
		expect(errors).toEqual([]);
		const aidi = extensions.find((extension) => extension.path === "<inline:aidi>");
		expect(aidi?.handlers.get("tool_call")).toHaveLength(1);
		expect([...(aidi?.tools.keys() ?? [])].sort()).toEqual([
			"finding_add",
			"ida_close",
			"ida_open",
			"ida_python",
			"ida_reference",
			"plan_panel",
			"report_write",
			"score_file",
			"task_list",
			"task_output",
			"task_stop",
			"vm_list",
			"vm_log",
			"vm_panel",
			"vm_start",
			"vm_stop",
			"xonsh",
		]);
		expect(aidi?.commands.has("vms")).toBe(true);
		expect(aidi?.commands.has("tasks")).toBe(true);
		expect(aidi?.flags.has("permission-gate")).toBe(true);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
