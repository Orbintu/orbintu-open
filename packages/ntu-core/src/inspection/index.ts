export {
  createFilesystemInspectionCapability,
  PathOutsideAuthorizedRootError,
} from "./capability.js";
export type {
  InspectionCapability,
  ReadFileObservation,
  ListDirectoryObservation,
  DirectoryEntryObservation,
  SearchTextObservation,
  TextMatchObservation,
} from "./capability.js";
export { runInspectionNTU } from "./runner.js";
export type { RunInspectionNTUDeps, InspectionResult } from "./runner.js";
export type { InspectionAction, InspectionPlan } from "./types.js";
