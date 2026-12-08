// Runs a session in a role: pi --role <name> picks a definition (role.ts) from the folders in the
// roles.paths setting, and the role sets the model, the effort, the tools, the advisor and when
// to compact, and gives its instruction at every turn. Generic: it knows no caller, only the
// folders it is given. Without --role, or a role noted in the session, it does nothing.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { allows, bashRefusal, findRole, type Role } from "./role.ts";

export const ROLE_ENTRY = "role";
// The advisor setting a provider reads per session (pi-claude-code's advisor-session patch).
export const ADVISOR_EVENT = "pi-claude-code:advisor";

type Active = Role & { missing?: boolean };

export default function roles(pi: ExtensionAPI) {
	pi.registerFlag("role", { type: "string", description: "Run the session in this role (a definition in the roles.paths setting's folders)" });

	let role: Active | undefined;
	let compacting = false;
	// The role is applied once per session, by whichever comes first: session_start, or a prompt
	// that beats it. An extension loaded ahead of this one (hc-inbox) can send the first message
	// while the session_start handlers before ours still run; that turn must already be in the role.
	let applied: { session: string; done: Promise<void> } | undefined;
	const ready = (ctx: ExtensionContext): Promise<void> => {
		const session = ctx.sessionManager.getSessionId();
		// Reported once, not thrown at every turn: what apply() set before failing still holds.
		if (applied?.session !== session)
			applied = { session, done: apply(ctx).catch((e) => notify(ctx, `roles: ${(e as Error).message}`, "error")) };
		return applied.done;
	};

	const paths = (): string[] => {
		const value = (pi.getSettings() as { roles?: { paths?: unknown } }).roles?.paths;
		return Array.isArray(value) ? value.filter((p): p is string => typeof p === "string") : [];
	};

	// The role this session was started in, so /resume keeps it without the flag.
	const noted = (ctx: ExtensionContext): string | undefined => {
		const branch = ctx.sessionManager.getBranch() as Array<{ type: string; customType?: string; data?: { name?: unknown } }>;
		for (let i = branch.length - 1; i >= 0; i--) {
			const e = branch[i];
			if (e.type === "custom" && e.customType === ROLE_ENTRY && typeof e.data?.name === "string") return e.data.name;
		}
		return undefined;
	};

	const notify = (ctx: ExtensionContext, text: string, level: "info" | "warning" | "error") => {
		if (ctx.hasUI) ctx.ui.notify(text, level);
		else console.error(text);
	};

	function resolveModel(ctx: ExtensionContext, id: string) {
		const slash = id.indexOf("/");
		if (slash > 0) return ctx.modelRegistry.find(id.slice(0, slash), id.slice(slash + 1));
		const own = ctx.model && ctx.modelRegistry.find(ctx.model.provider, id);
		return own ?? ctx.modelRegistry.getAvailable().find((m) => m.id === id);
	}

	async function apply(ctx: ExtensionContext) {
		const flag = pi.getFlag("role");
		const name = (typeof flag === "string" && flag.trim()) || noted(ctx);
		if (!name) {
			role = undefined;
			return;
		}
		let found: Role | undefined;
		let unreadable: string | undefined;
		try {
			found = findRole(name, paths());
		} catch (e) {
			unreadable = (e as Error).message;
		}
		if (!found) {
			// Fails closed: a role meant to restrict the session mustn't run unrestricted.
			role = { name, file: "", tools: [], prompt: "", missing: true };
			pi.events.emit("role", { name, fields: {} });
			const why = unreadable ? `role "${name}" can't be read (${unreadable})` : `no role "${name}" in ${paths().join(", ") || "roles.paths (unset)"}`;
			notify(ctx, `roles: ${why}; every tool is refused`, "error");
			return;
		}
		role = found;
		if (noted(ctx) !== role.name) pi.appendEntry(ROLE_ENTRY, { name: role.name, file: role.file });
		// A --model given on the command line wins over the role's: the caller asked for it.
		if (role.model && !process.argv.some((a) => a === "--model" || a.startsWith("--model="))) {
			const model = resolveModel(ctx, role.model);
			if (!model || !(await pi.setModel(model))) notify(ctx, `roles: ${role.name}: model ${role.model} isn't available`, "warning");
		}
		if (role.effort) pi.setThinkingLevel(role.effort as Parameters<typeof pi.setThinkingLevel>[0]);
		if (role.tools) pi.setActiveTools(pi.getActiveTools().filter((t) => allows(role!, t)));
		if (role.advisor) pi.events.emit(ADVISOR_EVENT, role.advisor);
		// For other extensions with a setting of their own in the definition.
		pi.events.emit("role", { name: role.name, fields: role.fields ?? {} });
	}

	pi.on("session_start", async (_event, ctx) => {
		compacting = false;
		await ready(ctx);
	});

	pi.on("input", async (_event, ctx) => {
		await ready(ctx);
	});

	// At every run, so /new, /compact and a resume keep it: the instruction as its own prompt
	// section (Pi patches only a changed section), and the tools again, in case anything
	// activated others since.
	pi.on("before_agent_start", async (event, ctx) => {
		await ready(ctx);
		if (!role) return;
		const options = event.systemPromptOptions;
		if (role.tools) options.selectedTools = options.selectedTools?.filter((t) => allows(role!, t));
		if (role.prompt) options.sections = { ...(options.sections ?? {}), role: role.prompt };
	});

	// An inactive tool stays callable from codemode scripts: every call is checked here,
	// nested ones included, and so is every command bash is given.
	pi.on("tool_call", (event) => {
		if (!role) return;
		if (!allows(role, event.toolName)) {
			return {
				block: true,
				reason: role.missing
					? `The role ${role.name} wasn't found, so no tool runs.`
					: `The ${role.name} role doesn't allow ${event.toolName}.`,
			};
		}
		if (event.toolName !== "bash" || !role.bash) return;
		const refused = bashRefusal(role, (event.input as { command?: unknown }).command);
		if (!refused) return;
		const allowed = role.bash.filter((p) => !p.startsWith("!"));
		return {
			block: true,
			reason:
				`The ${role.name} role refuses this command: ${refused}. In bash it runs one command at a time, ` +
				`without redirections, ;, &&, || or substitutions, and only ${allowed.length ? `these: ${allowed.join(" | ")}` : "what its list doesn't exclude"}` +
				`${role.bash.length > allowed.length ? ` (except ${role.bash.filter((p) => p.startsWith("!")).map((p) => p.slice(1)).join(" | ")})` : ""}. ` +
				"Don't work around it: delegate the rest (editing, building, committing) to a worker.",
		};
	});

	// Pi's own threshold is the window minus a reserve, the same for every session: the role's
	// is checked after each turn. Compacting stops the run, so a run cut mid-work is resumed.
	pi.on("turn_end", (event, ctx) => {
		if (!role?.compactAt || compacting) return;
		const tokens = ctx.getContextUsage()?.tokens;
		if (tokens == null || tokens < role.compactAt) return;
		compacting = true;
		const midRun = (event.message as { stopReason?: string }).stopReason === "toolUse";
		// Compacted or not, a run cut mid-work goes on: one that failed to compact would
		// otherwise stop there, without a word.
		const resume = (content: string) => {
			compacting = false;
			if (midRun) pi.sendMessage({ customType: "role-resume", content, display: false }, { triggerTurn: true });
		};
		ctx.compact({
			onComplete: () => resume("The context was compacted at this role's limit. Go on with the task."),
			onError: () => resume("Compacting at this role's limit failed. Go on with the task."),
		});
	});
}
