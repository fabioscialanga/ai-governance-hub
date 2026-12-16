import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * Interfaccia di archiviazione delle evidenze. Sostituibile (per esempio con un archivio a oggetti di un fornitore cloud)
 * senza toccare le rotte: il resto del codice conosce solo `storageKey`.
 */
export interface EvidenceStorage {
  /** Salva i byte e restituisce la chiave generata dal server (mai derivata dal nome del client). */
  put(tenantId: string, data: Buffer): Promise<{ storageKey: string; sha256: string; sizeBytes: number }>;
  get(storageKey: string): Promise<Buffer>;
}

export function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Archivio su disco locale: <root>/<tenantId>/<uuid>.bin, chiavi con prefisso tenant. */
export class LocalDiskStorage implements EvidenceStorage {
  constructor(private readonly root: string) {}

  async put(tenantId: string, data: Buffer) {
    if (!/^[0-9a-f-]{36}$/i.test(tenantId)) throw new Error('tenantId non valido');
    const storageKey = `${tenantId}/${randomUUID()}.bin`;
    const full = this.resolve(storageKey);
    await fs.mkdir(path.dirname(full), { recursive: true });
    // wx: mai sovrascrivere un oggetto esistente (versioni immutabili)
    await fs.writeFile(full, data, { flag: 'wx' });
    return { storageKey, sha256: sha256(data), sizeBytes: data.length };
  }

  async get(storageKey: string): Promise<Buffer> {
    return fs.readFile(this.resolve(storageKey));
  }

  private resolve(storageKey: string): string {
    if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.bin$/i.test(storageKey)) throw new Error('chiave di storage non valida');
    return path.join(this.root, ...storageKey.split('/'));
  }
}
