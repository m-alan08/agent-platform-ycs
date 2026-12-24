/**
 * Protocol version. Additive, backwards-compatible changes keep the major version.
 * Any breaking change increments PROTOCOL_MAJOR and MUST be announced in the coordination
 * channel and recorded in docs/protocol.md#changelog before merging.
 */
export const PROTOCOL_MAJOR = 1 as const;
export const PROTOCOL_VERSION = '1.16.0' as const;
export const API_PREFIX = '/v1' as const;
