export const ADDITIONAL_PROVIDER_IDS = Object.freeze([]);
export const ADDITIONAL_PROVIDER_DEFAULTS = Object.freeze({});
export const ADDITIONAL_PROVIDER_UI = Object.freeze({});

// The settings UI imports these helpers, but neither hosted provider is available.
export function aigrowDefaultContextWindow() { return null; }
export function usesInceptionDirectEndpoint() { return false; }
