export const NOT_RUN =
	"Not run: a message from the user arrived while the script ran, so the script stops here. The call had no effects. The message follows the script's result.";

export const cutNote = (count: number) =>
	`[${count} nested call${count === 1 ? " was" : "s were"} not run: a message from the user arrived while the script ran. ` +
	`${count === 1 ? "It" : "They"} had no effects. The message follows.]`;

// Steers queued and not yet handed to the model, and the scripts cut for them.
export class SteerWatch {
	private waiting = 0;
	private cut = new Map<string, number>();

	queued() {
		this.waiting++;
	}

	delivered() {
		if (this.waiting > 0) this.waiting--;
	}

	// The model starts answering: with steeringMode "all" (default.nix) Pi has handed it every
	// queued steer, so one still counted never queued (an input handler took it, as intercom
	// does with @mentions) and must not cut the scripts of this answer.
	responding() {
		this.waiting = 0;
	}

	reset() {
		this.waiting = 0;
		this.cut.clear();
	}

	// Whether a nested call of `parentId` must not run. `pending` is Pi's own count of
	// queued messages: a steer an input handler took (intercom's @mentions) never queued.
	cuts(parentId: string, pending: boolean) {
		if (this.waiting === 0 || !pending) return false;
		// Nested ids are "<model's call id>/<n>", deeper ones "<id>/<n>/<m>".
		const root = parentId.split("/")[0]!;
		this.cut.set(root, (this.cut.get(root) ?? 0) + 1);
		return true;
	}

	takeCut(toolCallId: string) {
		const count = this.cut.get(toolCallId) ?? 0;
		this.cut.delete(toolCallId);
		return count;
	}
}
