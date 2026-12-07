// The role each actor of the threads model runs Pi in: `pi --role <name>`, defined in
// herdr/roles/<name>.md. The global orchestrator is the dispatcher (A23), and the registry's
// stateless judge is the dispatcher's role in a fresh session (O6).
export const CONV_ROLES = Object.freeze({ dispatcher: "dispatcher", thread: "thread", worker: "worker" });
export const CONV_JUDGE_ROLE = CONV_ROLES.dispatcher;
