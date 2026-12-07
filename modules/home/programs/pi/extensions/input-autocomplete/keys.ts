// Down and Up through the suggestions: as in Claude Code, where a list of more than one
// suggestion keeps Up and Down, the suggestions keep them while they can cycle.

export type Step = "next" | "previous";

// The suggestion Down or Up moves to, or undefined when the key isn't the suggestions'.
// Up on the first one goes on to the prompt history.
export function cycle(step: Step | undefined, count: number, selected: number): number | undefined {
	if (step === "next") return count > 1 ? (selected + 1) % count : undefined;
	if (step === "previous") return selected > 0 ? selected - 1 : undefined;
	return undefined;
}
