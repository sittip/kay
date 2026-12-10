// File: backend/src/database/seeds/seed.ts
import type { TxClient } from '../database.service';
import { checkIntegrity, IntegrityReport, isIntegrityOk } from '../integrity';
import { seedMasterData } from './seed-master-data';
import { seedStockDocuments } from './seed-stock-documents';

export interface SeedResult {
  postedDocuments: string[];
  integrity: IntegrityReport;
}

/** Runs the full seed inside the caller's transaction. Safe to run repeatedly. */
export async function runSeed(client: TxClient): Promise<SeedResult> {
  const ids = await seedMasterData(client);
  const postedDocuments = await seedStockDocuments(client, ids);
  const integrity = await checkIntegrity(client);
  if (!isIntegrityOk(integrity)) {
    throw new Error(`Seed produced inconsistent stock data: ${JSON.stringify(integrity)}`);
  }
  return { postedDocuments, integrity };
}
