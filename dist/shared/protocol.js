/**
 * Lightweight typed RPC message helpers for Chrome runtime & tabs communication.
 */

/**
 * Resolve effective model capability metadata from user settings.
 * @param {object} settings
 * @param {Array<object>} catalog
 */
export function resolveActiveModel(settings, catalog) {
  const custom = (settings.customModel || '').trim();
  const activeId = custom || settings.model || 'deepseek-flash';
  const preset = catalog.find((m) => m.id === activeId);

  if (preset) {
    return {
      id: preset.id,
      label: preset.label,
      supportsVision: Boolean(preset.supportsVision && settings.enableVision !== false),
      supportsThinking: Boolean(preset.supportsThinking)
    };
  }

  // Heuristic for custom model IDs (e.g., deepseek-flash-*, vl, vision, gpt-4o, claude, gemini)
  const lower = activeId.toLowerCase();
  const likelyVision =
    lower.includes('flash') ||
    lower.includes('vl') ||
    lower.includes('vision') ||
    lower.includes('4o') ||
    lower.includes('claude') ||
    lower.includes('gemini');
  const likelyThinking =
    lower.includes('flash') ||
    lower.includes('pro') ||
    lower.includes('reasoner') ||
    lower.includes('r1');

  return {
    id: activeId,
    label: activeId,
    supportsVision: Boolean(likelyVision && settings.enableVision !== false),
    supportsThinking: likelyThinking
  };
}

/**
 * Normalize DeepSeek / OpenAI-compatible baseURL so `/chat/completions` appends cleanly.
 * @param {string} rawUrl
 * @returns {string}
 */
export function normalizeBaseUrl(rawUrl) {
  const trimmed = (rawUrl || 'https://api.deepseek.com').trim().replace(/\/+$/, '');
  if (!trimmed) return 'https://api.deepseek.com';
  return trimmed;
}

/**
 * Generate a compact unique ID.
 * @param {string} [prefix]
 */
export function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Sleep utility supporting AbortSignal.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 */
export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}
