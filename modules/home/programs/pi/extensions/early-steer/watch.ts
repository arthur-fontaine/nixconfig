export const NOT_RUN =
	"Not run: a message from the user arrived while the script ran, so the script stops here. The call had no effects. The message follows the script's result.";

const SHOWN = 5;

// Named, so the model sees a cleanup the script meant to do (a server to stop) didn't happen.
export function cutNote(calls: string[]) {
	const count = calls.length;
	const listed = calls.slice(0, SHOWN).join("; ") + (count > SHOWN ? `; and ${count - SHOWN} more` : "");
	return (
		`[${count} nested call${count === 1 ? " was" : "s were"} not run: a message from the user arrived while the script ran. ` +
		`${count === 1 ? "It" : "They"} had no effects: ${listed}. The message follows.]`
	);
}

export function describeCall(name: string, input: unknown) {
	const args = JSON.stringify(input ?? {});
	return `${name} ${args.length > 80 ? `${args.slice(0, 79)}…` : args}`;
}

// Steers queued and not yet handed to the model, and the scripts cut for them.
export class SteerWatch {
	private waiting = 0;
	private cut = new Map<string, string[]>();

	queued() {
		this.waiting++;
	}

	delivered() {
		if (this.waiting > 0) this.waiting--;
	}

	// A turn starts: with steeringMode "all" (default.nix) Pi took every queued steer just before
	// and hands them over just after, so one still counted never queued (an input handler took
	// it, as intercom does with @mentions) and must not cut the scripts of this turn. One sent
	// from here on, while the model is slow to answer, still counts.
	turnStarted() {
		this.waiting = 0;
	}

	reset() {
		this.waiting = 0;
		this.cut.clear();
	}

	// Whether a nested call of `parentId` must not run. `pending` is Pi's own count of
	// queued messages: a steer an input handler took (intercom's @mentions) never queued.
	cuts(parentId: string, pending: boolean, call: string) {
		if (this.waiting === 0 || !pending) return false;
		// Nested ids are "<model's call id>/<n>", deeper ones "<id>/<n>/<m>".
		const root = parentId.split("/")[0]!;
		this.cut.set(root, [...(this.cut.get(root) ?? []), call]);
		return true;
	}

	takeCut(toolCallId: string) {
		const calls = this.cut.get(toolCallId) ?? [];
		this.cut.delete(toolCallId);
		return calls;
	}
}
