import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { PayoutChecklistEntry, PayoutChecklistSource } from './deriv-types';
import { calcPayoutRatioFromSettlement, formatContractLabel } from './simulation-engine';
import { getContractYieldKey } from './ratio-recovery';

export const PAYOUT_CHECKLIST_COOKIE_NAME = 'deriv_payout_checklist';
const TMP_CHECKLIST_PATH = path.join('/tmp', 'deriv-payout-checklist.json');

declare global {
  // eslint-disable-next-line no-var
  var __derivPayoutChecklistStore: Record<string, PayoutChecklistEntry> | undefined;
}

function round2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

function round4(val: number): number {
  return Math.round((val + Number.EPSILON) * 10000) / 10000;
}

function getSourceRank(source: PayoutChecklistSource): number {
  switch (source) {
    case 'manual':
      return 4;
    case 'deriv_settlement':
      return 3;
    case 'deriv_contract':
    case 'deriv_balance':
      return 2;
    case 'deriv_proposal':
    default:
      return 1;
  }
}

export function normalizeContractType(type: string): string {
  const clean = String(type || '').toUpperCase().replace(/^DIGIT/, '');
  return clean.startsWith('DIGIT') ? clean : `DIGIT${clean}`;
}

export function buildChecklistKey(symbol: string, contractType: string, barrier?: number | string): string {
  const normalized = normalizeContractType(contractType);
  return `${String(symbol || 'R_10').toUpperCase()}_${getContractYieldKey(normalized, barrier)}`;
}

export function isChecklistEntryFixed(entry?: PayoutChecklistEntry | null): boolean {
  if (!entry) return false;
  return Boolean(entry.fixed || entry.source === 'manual' || (entry.verified && (entry.verifiedTradesCount || 0) >= 2));
}

function mergeEntries(
  base: Record<string, PayoutChecklistEntry>,
  incoming: Record<string, PayoutChecklistEntry>
): Record<string, PayoutChecklistEntry> {
  const merged: Record<string, PayoutChecklistEntry> = { ...base };
  for (const [key, item] of Object.entries(incoming)) {
    if (!item || !Number.isFinite(Number(item.payoutRatio)) || Number(item.payoutRatio) <= 0.01) continue;
    const prev = merged[key];
    if (!prev) {
      merged[key] = item;
      continue;
    }
    const prevFixed = isChecklistEntryFixed(prev);
    const nextFixed = isChecklistEntryFixed(item);
    if (prevFixed && !nextFixed) continue;
    if (nextFixed && !prevFixed) {
      merged[key] = item;
      continue;
    }
    const prevRank = getSourceRank(prev.source);
    const nextRank = getSourceRank(item.source);
    if (nextRank > prevRank || (nextRank === prevRank && item.updatedAt >= prev.updatedAt)) {
      merged[key] = item;
    }
  }
  return merged;
}

export async function loadBackendPayoutChecklist(cookieRaw?: string): Promise<Record<string, PayoutChecklistEntry>> {
  let store: Record<string, PayoutChecklistEntry> = globalThis.__derivPayoutChecklistStore
    ? { ...globalThis.__derivPayoutChecklistStore }
    : {};

  try {
    const fileContent = await fs.readFile(TMP_CHECKLIST_PATH, 'utf8');
    const parsedFile = JSON.parse(fileContent);
    if (parsedFile && typeof parsedFile === 'object') {
      store = mergeEntries(store, parsedFile as Record<string, PayoutChecklistEntry>);
    }
  } catch {
    // /tmp cache may not exist yet on cold start
  }

  if (cookieRaw) {
    try {
      const decoded = decodeURIComponent(cookieRaw);
      const parsedCookie = JSON.parse(decoded);
      if (parsedCookie && typeof parsedCookie === 'object') {
        store = mergeEntries(store, parsedCookie as Record<string, PayoutChecklistEntry>);
      }
    } catch {
      // Ignore malformed cookie payload
    }
  }

  globalThis.__derivPayoutChecklistStore = store;
  return store;
}

async function saveBackendPayoutChecklist(map: Record<string, PayoutChecklistEntry>): Promise<void> {
  globalThis.__derivPayoutChecklistStore = map;
  const tmpWritePath = `${TMP_CHECKLIST_PATH}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    await fs.writeFile(tmpWritePath, JSON.stringify(map), 'utf8');
    await fs.rename(tmpWritePath, TMP_CHECKLIST_PATH);
  } catch {
    try {
      await fs.unlink(tmpWritePath);
    } catch {}
    // Non-fatal in read-only runtimes
  }
}

export function serializeChecklistCookie(map: Record<string, PayoutChecklistEntry>): string {
  // Keep newest fixed/verified entries while staying comfortably inside 4KB browser/proxy cookie limits
  const sorted = Object.entries(map).sort(([, a], [, b]) => {
    const aFixed = isChecklistEntryFixed(a);
    const bFixed = isChecklistEntryFixed(b);
    if (aFixed !== bFixed) return aFixed ? -1 : 1;
    if (a.verified !== b.verified) return a.verified ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });

  const acc: Record<string, PayoutChecklistEntry> = {};
  let encoded = encodeURIComponent('{}');
  for (const [key, entry] of sorted) {
    if (Object.keys(acc).length >= 16) break;
    const candidate = { ...acc, [key]: entry };
    const nextEncoded = encodeURIComponent(JSON.stringify(candidate));
    if (nextEncoded.length > 3000) break;
    acc[key] = entry;
    encoded = nextEncoded;
  }
  return encoded;
}

export interface RecordSettlementInput {
  symbol: string;
  contractType: string;
  barrier?: number;
  stake: number;
  profit?: number;
  totalPayout?: number;
  appProfit?: number;
  contractId?: string | number;
  source?: PayoutChecklistSource;
  won?: boolean;
}

export async function recordBackendPayoutSettlement(
  input: RecordSettlementInput,
  cookieRaw?: string
): Promise<{
  entry: PayoutChecklistEntry | null;
  checklist: Record<string, PayoutChecklistEntry>;
  parityMatched: boolean;
  correctedProfit: number | null;
}> {
  const checklist = await loadBackendPayoutChecklist(cookieRaw);
  const symbol = String(input.symbol || 'R_10').toUpperCase();
  const contractType = normalizeContractType(input.contractType);
  const barrier =
    input.barrier !== undefined && input.barrier !== null && !Number.isNaN(Number(input.barrier))
      ? Math.floor(Number(input.barrier))
      : undefined;
  const stake = Number(input.stake);
  if (!Number.isFinite(stake) || stake <= 0 || !contractType) {
    return { entry: null, checklist, parityMatched: true, correctedProfit: null };
  }

  const key = buildChecklistKey(symbol, contractType, barrier);
  const existing = checklist[key];
  const source: PayoutChecklistSource = input.source || 'deriv_settlement';

  const wonProfit = input.profit !== undefined && Number(input.profit) > 0 ? Number(input.profit) : undefined;
  const computedRatio = calcPayoutRatioFromSettlement(stake, wonProfit, input.totalPayout);

  const correctedProfit =
    input.profit !== undefined && Number.isFinite(Number(input.profit))
      ? round2(Number(input.profit))
      : null;

  const parityMatched =
    input.appProfit !== undefined && correctedProfit !== null
      ? Math.abs(Number(input.appProfit) - correctedProfit) <= 0.02
      : true;

  if (!computedRatio) {
    // Losing trade with no totalPayout metadata: still keep existing entry & log parity if needed
    if (existing && input.appProfit !== undefined && correctedProfit !== null) {
      const updatedExisting: PayoutChecklistEntry = {
        ...existing,
        lastAppProfit: round2(Number(input.appProfit)),
        settlementSynced: parityMatched,
        lastContractId: input.contractId ?? existing.lastContractId,
        updatedAt: Date.now(),
      };
      const nextMap = { ...checklist, [key]: updatedExisting };
      await saveBackendPayoutChecklist(nextMap);
      return { entry: updatedExisting, checklist: nextMap, parityMatched, correctedProfit };
    }
    return { entry: existing || null, checklist, parityMatched, correctedProfit };
  }

  // Once payout is fixed from the first 1-2 trades (or manual), keep it locked and never overwrite
  if (isChecklistEntryFixed(existing) && source !== 'manual') {
    const expectedFromFixed = round2(stake * existing.payoutRatio);
    const fixedParity =
      input.appProfit !== undefined
        ? Math.abs(Number(input.appProfit) - expectedFromFixed) <= 0.02
        : true;
    return {
      entry: existing,
      checklist,
      parityMatched: fixedParity,
      correctedProfit,
    };
  }

  const ratio = round4(computedRatio);
  const existingRank = existing ? getSourceRank(existing.source) : 0;
  const incomingRank = getSourceRank(source);

  // Preserve higher-authority verified Deriv contract/settlement against lower-authority proposal quotes
  if (existing && incomingRank < existingRank) {
    return {
      entry: existing,
      checklist,
      parityMatched:
        input.appProfit !== undefined && wonProfit !== undefined
          ? Math.abs(Number(input.appProfit) - wonProfit) <= 0.02
          : parityMatched,
      correctedProfit,
    };
  }

  const expectedNet = round2(stake * ratio);
  const netProfitToStore = wonProfit !== undefined ? round2(wonProfit) : expectedNet;
  const totalPayoutToStore =
    input.totalPayout !== undefined && Number(input.totalPayout) > stake
      ? round2(Number(input.totalPayout))
      : round2(stake + netProfitToStore);

  const isVerifiedSource = source !== 'deriv_proposal';
  const isNewContract =
    isVerifiedSource &&
    input.contractId !== undefined &&
    String(input.contractId) !== String(existing?.lastContractId || '');

  const prevCount = existing?.verifiedTradesCount || 0;
  const nextCount = isVerifiedSource
    ? (existing ? (isNewContract ? prevCount + 1 : Math.max(1, prevCount)) : 1)
    : prevCount;
  const isNowFixed = source === 'manual' || (isVerifiedSource && nextCount >= 2) || Boolean(existing?.fixed);

  const entry: PayoutChecklistEntry = {
    key,
    symbol,
    contractType,
    barrier,
    label: formatContractLabel(contractType, barrier),
    lastStake: round2(stake),
    lastSettlementProfit: netProfitToStore,
    lastSettlementPayout: totalPayoutToStore,
    payoutRatio: ratio,
    payoutPercent: round2(ratio * 100),
    source,
    verified: isVerifiedSource || Boolean(existing?.verified),
    verifiedTradesCount: nextCount,
    fixed: isNowFixed,
    lastContractId: input.contractId ?? existing?.lastContractId,
    lastAppProfit: input.appProfit !== undefined ? round2(Number(input.appProfit)) : existing?.lastAppProfit,
    settlementSynced: parityMatched,
    updatedAt: Date.now(),
  };

  const nextMap = { ...checklist, [key]: entry };
  await saveBackendPayoutChecklist(nextMap);

  return { entry, checklist: nextMap, parityMatched, correctedProfit };
}

export async function verifySettlementAgainstBackendChecklist(
  params: {
    symbol: string;
    contractType: string;
    barrier?: number;
    stake: number;
    appProfit?: number;
  },
  cookieRaw?: string
): Promise<{
  matched: boolean;
  verifiedRatio: number | null;
  expectedProfit: number | null;
  entry: PayoutChecklistEntry | null;
}> {
  const checklist = await loadBackendPayoutChecklist(cookieRaw);
  const key = buildChecklistKey(params.symbol, params.contractType, params.barrier);
  const entry = checklist[key] || null;
  if (!entry) {
    return { matched: true, verifiedRatio: null, expectedProfit: null, entry: null };
  }

  const expectedProfit = round2(params.stake * entry.payoutRatio);
  const matched =
    params.appProfit !== undefined
      ? Math.abs(Number(params.appProfit) - expectedProfit) <= 0.02
      : true;

  return {
    matched,
    verifiedRatio: entry.payoutRatio,
    expectedProfit,
    entry,
  };
}
