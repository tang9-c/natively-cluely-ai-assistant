export const DOUBAO_CHAT_MODEL = "doubao-seed-2-0-lite-260428";
export const DOUBAO_VISION_MODEL = DOUBAO_CHAT_MODEL;
export const DOUBAO_STRUCTURED_MODEL = DOUBAO_CHAT_MODEL;
export const DOUBAO_STRUCTURED_PROVIDER_LABEL = `Doubao (${DOUBAO_STRUCTURED_MODEL})`;

// Resolve retired built-ins at read/request time, leaving saved settings and custom endpoints intact.
export const RETIRED_DOUBAO_CHAT_MODEL = "doubao-seed-2-0-lite-260215";

export function resolveDoubaoModel(id: string): string {
    if (id === RETIRED_DOUBAO_CHAT_MODEL) return DOUBAO_CHAT_MODEL;
    if (id === "doubao-1-5-pro-32k-250115") return DOUBAO_STRUCTURED_MODEL;
    return id;
}
