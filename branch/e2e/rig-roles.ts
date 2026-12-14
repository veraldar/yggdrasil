/** The role file of a rig brain whose turns the MOCK upstream answers: every built-in role homed on the
 *  root. A fresh brain homes its roles on Claude Code wherever it finds the engine (12-02), and a rig
 *  would then run the real thing — or fail inside its fake-root namespace ("--dangerously-skip-permissions
 *  cannot be used with root"). Coordinator (MAIN) is on the root anyway. */
export const ROOT_ROLES = ['lead', 'build', 'fix', 'research', 'review', 'marketer', 'integrator'];

export const rootRolesFile = (): string =>
  JSON.stringify({ agent: Object.fromEntries(ROOT_ROLES.map((r) => [r, { harness: 'root', model: 'mock' }])) });
