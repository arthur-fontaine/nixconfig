// What an agent's status means to the person: Herdr's four (working, blocked, done, idle) and
// hc's, read the same way by the mods. blocked is a question, done is a finished turn nobody has
// looked at yet, working is a turn under way, idle is the rest (and any status not listed).
//
// The two sources differ on done and idle: Herdr's done is "finished while unseen" and becomes
// idle once the person looks; hc keeps its own status for a terminal and doesn't know what was
// seen. Only blocked and working mean the same in both, so a rule that must agree with hc (the
// registry's needs-you of a thread) uses convUrgent, not convNeedsYou.

// Most urgent first: blocked > done > working > idle.
export const CONV_RANK = { blocked: 3, done: 2, working: 1, idle: 0 };

// Waits for the person: blocked, or done and unseen (jump, the sidebar's Needs you).
export const convNeedsYou = (status) => status === "blocked" || status === "done";

// Asks the person something right now: the "needs you" count and tone.
export const convUrgent = (status) => status === "blocked";

// A turn is under way.
export const convBusy = (status) => status === "working";
