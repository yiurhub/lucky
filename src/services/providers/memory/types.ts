/** Memory CRUD types — local, no mem0ai dependency. The MemoryProvider
 *  ABC's optional CRUD methods use these; the community mem0 plugin
 *  wraps its own types into this shape at the boundary. */

export interface MemoryItemShape {
  id: string;
  memory: string;
  metadata?: Record<string, unknown>;
  createdAt?: string;
  score?: number;
}

export interface MemorySearchResult {
  results: MemoryItemShape[];
}