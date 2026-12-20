export type {
  Connector,
  ConnectorResource,
  ConnectorPermissionState,
  ConnectorReadResult,
  ConnectorSearchQuery,
  ConnectorWatchEvent,
} from "./connector.js";
export { createNoConnector, ConnectorNotConfiguredError, NO_CONNECTOR_NAME } from "./no-connector.js";
export { createGitHubConnector } from "./github/github-connector.js";
export type { GitHubConnectorConfig } from "./github/github-connector.js";
export { GitHubAuthError, GitHubApiError, ConnectorDisconnectedError, UnknownGitHubResourceError } from "./github/errors.js";
