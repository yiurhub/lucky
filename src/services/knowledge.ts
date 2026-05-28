import { LocalDocumentIndex, LocalEmbeddings } from "vectra";
import { createFsFromVolume, Volume } from "memfs";

// Use memfs for knowledge storage
const knowledgeFs = createFsFromVolume(new Volume());
const KNOWLEDGE_DIR = "/knowledge";
const VECTOR_STORE_DIR = `${KNOWLEDGE_DIR}/vector_store`;
const CATALOG_PATH = `${KNOWLEDGE_DIR}/documents.json`;

interface KnowledgeDocument {
  id: string;
  name: string;
  uri: string;
  docType: string;
  content: string;
  metadata: Record<string, unknown>;
}

interface KnowledgeSearchResult {
  id: string;
  name: string;
  content: string;
  docType: string;
  score: number;
}

interface DocumentEntry {
  id: string;
  name: string;
  uri: string;
  docType: string;
  content: string;
  filePath: string;
  importedAt: number;
}

let vectorIndex: LocalDocumentIndex | null = null;
let embeddingsAvailable = true;

export async function initKnowledge(): Promise<void> {
  if (!knowledgeFs.existsSync(KNOWLEDGE_DIR)) {
    knowledgeFs.mkdirSync(KNOWLEDGE_DIR, { recursive: true });
  }
  if (!knowledgeFs.existsSync(VECTOR_STORE_DIR)) {
    knowledgeFs.mkdirSync(VECTOR_STORE_DIR, { recursive: true });
  }

  try {
    const embeddings = new LocalEmbeddings();
    vectorIndex = new LocalDocumentIndex({
      folderPath: VECTOR_STORE_DIR,
      indexName: "knowledge-index",
      embeddings,
    });
    if (!(await vectorIndex.isCatalogCreated())) {
      await vectorIndex.createIndex({ version: 1 });
    }
  } catch {
    embeddingsAvailable = false;
    console.warn("Vector embeddings unavailable, using document catalog fallback");
  }
}

function loadDocumentCatalog(): DocumentEntry[] {
  try {
    if (knowledgeFs.existsSync(CATALOG_PATH)) {
      return JSON.parse(knowledgeFs.readFileSync(CATALOG_PATH, "utf-8") as string);
    }
  } catch { /* ignore */ }
  return [];
}

function saveDocumentCatalog(documents: DocumentEntry[]): void {
  knowledgeFs.writeFileSync(CATALOG_PATH, JSON.stringify(documents, null, 2));
}

function detectDocType(filename: string): string {
  const ext = filename.toLowerCase().split(".").pop() || "";
  const types: Record<string, string> = {
    md: "markdown", markdown: "markdown", txt: "text", json: "json",
    pdf: "pdf", html: "html", htm: "html", csv: "csv",
  };
  return types[ext] || "text";
}

/**
 * Import content directly as knowledge (supports any text content)
 */
export async function importContent(
  content: string,
  name: string,
  docType?: string,
  sourceUri?: string
): Promise<string> {
  await initKnowledge();
  const docId = crypto.randomUUID();
  const uri = sourceUri || `inline:${name}`;
  const type = docType || detectDocType(name);
  const importedAt = Date.now();

  if (vectorIndex && embeddingsAvailable) {
    try {
      await vectorIndex.upsertDocument(uri, content, type, {
        documentId: docId, name, filePath: uri, importedAt,
      });
    } catch { /* ignore */ }
  }

  const docs = loadDocumentCatalog();
  docs.push({ id: docId, name, uri, docType: type, content, filePath: uri, importedAt });
  saveDocumentCatalog(docs);
  return docId;
}

/**
 * Import from file path (reads into memory via memfs-like content)
 */
export async function importFile(filePath: string, name?: string): Promise<string> {
  // Read file content as string - can be from memfs workspace or real path
  let content: string;
  try {
    if (knowledgeFs.existsSync(filePath)) {
      content = knowledgeFs.readFileSync(filePath, "utf-8") as string;
    } else {
      // Try reading from real filesystem for external imports
      const { readFileSync, existsSync } = await import("fs");
      if (!existsSync(filePath)) throw new Error(`File not found: ${filePath}`);
      content = readFileSync(filePath, "utf-8");
    }
  } catch (e: any) {
    throw new Error(`Cannot read file: ${e.message}`);
  }

  const docName = name || filePath.split(/[\\/]/).pop() || "unknown";
  return importContent(content, docName, detectDocType(docName), `file:${filePath}`);
}

/**
 * Import entire directory of knowledge files
 */
export async function importDirectory(dirPath: string, pattern?: string): Promise<string[]> {
  const allowedExts = pattern
    ? pattern.split(",").map(e => e.trim().toLowerCase().replace(/^\./, ""))
    : ["md", "markdown", "txt", "json", "csv"];

  const importedIds: string[] = [];

  try {
    const { readdirSync, statSync } = await import("fs");
    const files = readdirSync(dirPath);
    for (const file of files) {
      const full = `${dirPath}/${file}`;
      const stat = statSync(full);
      if (stat.isDirectory()) {
        const sub = await importDirectory(full, pattern);
        importedIds.push(...sub);
      } else {
        const ext = file.split(".").pop()?.toLowerCase() || "";
        if (allowedExts.includes(ext)) {
          try {
            const id = await importFile(full);
            importedIds.push(id);
          } catch { /* skip */ }
        }
      }
    }
  } catch (e: any) {
    throw new Error(`Cannot read directory: ${e.message}`);
  }

  return importedIds;
}

export async function searchKnowledge(query: string, limit: number = 10): Promise<KnowledgeSearchResult[]> {
  await initKnowledge();

  if (vectorIndex && embeddingsAvailable) {
    try {
      const results = await vectorIndex.queryDocuments(query, { maxDocuments: limit, maxChunks: 3 });
      const searchResults: KnowledgeSearchResult[] = [];
      for (const r of results) {
        const text = await r.loadText();
        const meta = await r.loadMetadata();
        searchResults.push({
          id: (meta?.documentId as string) || r.uri,
          name: (meta?.name as string) || r.uri,
          content: text,
          docType: r.uri.split(".").pop() || "text",
          score: r.score,
        });
      }
      if (searchResults.length > 0) return searchResults;
    } catch { /* fall through */ }
  }

  // Keyword fallback
  const docs = loadDocumentCatalog();
  const ql = query.toLowerCase();
  return docs
    .map(d => ({
      doc: d,
      score: d.content.toLowerCase().includes(ql)
        ? d.content.toLowerCase().split(ql).length - 1 : 0,
    }))
    .filter(s => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(s => ({
      id: s.doc.id, name: s.doc.name,
      content: s.doc.content, docType: s.doc.docType, score: s.score,
    }));
}

export async function listKnowledge(): Promise<KnowledgeDocument[]> {
  await initKnowledge();
  const docs = loadDocumentCatalog();
  return docs.map(d => ({
    id: d.id, name: d.name, uri: d.uri,
    docType: d.docType, content: d.content,
    metadata: { filePath: d.filePath, importedAt: d.importedAt },
  }));
}

export async function deleteKnowledge(documentId: string): Promise<void> {
  await initKnowledge();
  if (vectorIndex) {
    try {
      const docs = await vectorIndex.listDocuments();
      for (const d of docs) {
        const meta = await d.loadMetadata();
        if ((meta?.documentId as string) === documentId) {
          await vectorIndex.deleteDocument(d.uri);
          break;
        }
      }
    } catch { /* ignore */ }
  }
  const filtered = loadDocumentCatalog().filter(d => d.id !== documentId);
  saveDocumentCatalog(filtered);
}

export async function getKnowledgeStats(): Promise<{ documents: number; indexPath: string }> {
  await initKnowledge();
  return { documents: loadDocumentCatalog().length, indexPath: VECTOR_STORE_DIR };
}
