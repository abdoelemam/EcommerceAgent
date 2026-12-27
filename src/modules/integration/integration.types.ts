import type { IntegrationScope } from "./integration.config.js";

export interface IntegrationAuthContext {
    clientId: string;
    scopes: IntegrationScope[];
    tokenId: string;
}

export interface IntegrationValidatedData {
    query?: unknown;
    params?: unknown;
    body?: unknown;
}

declare global {
    namespace Express {
        interface Request {
            integration?: IntegrationAuthContext;
            integrationValidated?: IntegrationValidatedData;
            requestId?: string;
        }
    }
}

export {};
