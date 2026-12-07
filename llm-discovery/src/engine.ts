export { DISCOVERY_NAMESPACE, discoverEndpoint } from './engine/discover.ts'
export { assertUsableApiKey, normalizeApiKey } from './engine/api-key.ts'
export type { ApiKeyProblem } from './engine/api-key.ts'
export { Config, resolveDiscoveryConfig } from './engine/config.ts'
export type { EngineSwitches, ResolvedDiscoveryConfig } from './engine/config.ts'
export { discoveryEngines } from './engine/engines.ts'
export type { DiscoveredModel, DiscoveryEngine, EngineVerdict, ProbeFacts } from './engine/engines.ts'
export { enrichModels } from './engine/enrich.ts'
export { fetchJson } from './engine/http.ts'
export type { FetchJsonOptions, JsonFetch, JsonFetchFailure } from './engine/http.ts'
export { catalogInputModalities, catalogReasoningEfforts, inputModalitiesOf } from './engine/catalog.ts'
export type { ReasoningEfforts } from './engine/catalog.ts'
export { MODELS_DEV_URL, normalizeLevel, normalizeModelName, parseCatalog, parseModalities, parseModelFacts } from './catalog/models-dev.ts'
export type { ModelFacts } from './catalog/models-dev.ts'
export {
  CATALOG_SERVICE, CREDENTIAL_REF_PATTERN, DISCOVERY_MODELS_PATH, DISCOVERY_NS, DYNAMIC_NS, DYNAMIC_PROBE_PATH, DYNAMIC_ROUTES_PATH,
  PI_AI_NS, ROUTE_PATTERN, ROUTE_PROTOCOLS, THINKING_LEVELS, CATALOG_PATH, CATALOG_STATUS_PATH,
  catalogEnvelope, catalogKeyCandidates, catalogKeyIndexOf, deriveKeyRef, endpointInputModalities, endpointReasoningEfforts,
  mergeCatalogEnvelopes, messageOf, readJsonBody, reasoningEffortsOf, rejectUnauthorized, resolveCatalogKey, sendError, sendJson,
} from './vocabulary.ts'
export type {
  CatalogEnvelope, CatalogFact, CatalogKeyIndex, CatalogStatus, ConnectionGateFace, EndpointReasoning, ModelModalities,
  ModelModality, RouteProtocol, RouteRequest, RouteResponse, SharedCatalog, ThinkingLevel, WebServerRouteFace,
} from './vocabulary.ts'
