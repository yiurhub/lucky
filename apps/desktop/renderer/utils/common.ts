/**
 * Common utility functions for the renderer.
 */

/**
 * Generate a unique ID using crypto.randomUUID.
 * Falls back to a timestamp-based ID if crypto.randomUUID is unavailable.
 */
export function uuid(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  // Fallback for environments without crypto.randomUUID
  return `id-${Date.now()}-${Math.random().toString(36).substring(2, 15)}`;
}
