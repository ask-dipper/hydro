// Loaded explicitly by the trial runner. The runner, not Pi, owns Docker.
// A dialog carries the command over RPC; never execute a local fallback.
import { Type } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
    if (process.env.DIPPER_TRIAL_ROLE === "worker") {
        pi.registerTool({
            name: "terminal",
            label: "Workspace terminal",
            description: "Run a Bash command in the business workspace (/work). Files persist; the shell starts fresh each time. Dipper and Python 3 are installed.",
            parameters: Type.Object({ command: Type.String() }),
            async execute(id, { command }, _signal, _update, ctx) {
                const result = await ctx.ui.input("terminal", JSON.stringify({ id, command }));
                if (!result) throw new Error("No workspace terminal.");
                const { exit, output } = JSON.parse(result);
                return {
                    content: [{ type: "text", text: output + "\n[exit: " + (exit ?? "stopped") + "]" }],
                    details: { exit },
                    isError: exit !== 0,
                };
            },
        });
    }
    pi.on("session_start", (_event, ctx) => {
        ctx.ui.setStatus("trial-tools", JSON.stringify(pi.getActiveTools()));
    });
    pi.on("tool_call", (event) => {
        if (event.toolName !== "terminal" || process.env.DIPPER_TRIAL_ROLE !== "worker") {
            return { block: true, reason: "Tool unavailable in this trial." };
        }
    });
}
