/**
 * O's complete action vocabulary. Deliberately closed and small: O is a
 * deterministic control kernel that selects among these, not an
 * open-ended planner. RUN_R/RUN_B/RUN_I dispatch to the R/B/I ports;
 * the other five are leaf decisions handed back to whatever's driving
 * the kernel (a future orchestration loop, not built here).
 */
export const O_CONTROL_ACTIONS = [
  "RUN_R",
  "RUN_B",
  "RUN_I",
  "ASK_USER",
  "WAIT",
  "FORM_WORK",
  "VERIFY",
  "COMPLETE",
] as const;

export type OControlAction = (typeof O_CONTROL_ACTIONS)[number];
