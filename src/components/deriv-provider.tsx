
"use client";

import React, { createContext, useContext, useEffect, useRef, useState, useCallback, useMemo } from 'react';
import type { MarketSymbol, Tick, AuthState, TradeHistoryItem, StrategyType, StrategyParams, ExecutionSettings, BalanceOverride, RobotId, DerivContextType, SessionProtocolSettings, TotalPnlState, HistoricalAnalysisResult, SavedToken, DiscoveredPattern, PayoutChecklistEntry, PayoutChecklistSource } from '@/lib/deriv-types';
import { getDigit, getMarketPrecision, recordMarketPrecision, settleSimulatedTrade, calculateSimulationProfit, TARGET_NET_YIELDS, calcPayoutRatioFromSettlement, formatContractLabel } from '@/lib/simulation-engine';
import { DEFAULT_RATIO_RECOVERY_STATE, type RatioRecoveryState, calcAutoMartingaleLoss, calcMaxConsecutiveLosses, getAutoMartingaleNextStake, getContractYieldKey, getRatioRecoveryNextStake, stepRatioRecoveryState } from '@/lib/ratio-recovery';
import { analyzeMagicBox } from '@/lib/magic-box-engine';
import { IS_STATIC_HOST, directDerivBulkPurchase, directDerivLogin, directDerivWsOtp } from '@/lib/deriv-client-api';
import { toast } from "@/hooks/use-toast";

const DerivContext = createContext<DerivContextType | undefined>(undefined);

const FALLBACK_MARKETS: MarketSymbol[] = [
  { symbol: 'R_10', display_name: 'Volatility 10 Index', market_display_name: 'Synthetic Indices', submarket_display_name: 'Random Indices' },
  { symbol: 'R_25', display_name: 'Volatility 25 Index', market_display_name: 'Synthetic Indices', submarket_display_name: 'Random Indices' },
  { symbol: 'R_50', display_name: 'Volatility 50 Index', market_display_name: 'Synthetic Indices', submarket_display_name: 'Random Indices' },
  { symbol: 'R_75', display_name: 'Volatility 75 Index', market_display_name: 'Synthetic Indices', submarket_display_name: 'Random Indices' },
  { symbol: 'R_100', display_name: 'Volatility 100 Index', market_display_name: 'Synthetic Indices', submarket_display_name: 'Random Indices' },
];

const DEFAULT_STRATEGY_PARAMS: StrategyParams = { 
  overBarrier: '4', underBarrier: '5', matchDigit: '0', differDigit: '0', differStrategy: 'static', differDigitsToTrade: '1,7', differEntryTriggers: '1,5,7', continuityContract: 'even_odd', continuityStrategy: 'continuous', continuityPattern1: '', continuityDirection1: 'even', continuityPattern2: '', continuityDirection2: 'odd', matchStrategy: 'scanner', matchDigitsToTrade: '0', matchEntryDigits: '1,5,3,4', matchEntryCount: '1', aiMissingDigitsCount: '3', aiScannerMode: 'over_under', aiGreaterCount: '4', aiLesserCount: '3', magicMultiMarketEnabled: false, magicSelectedMarkets: ['R_10', 'R_25', 'R_50', 'R_75', 'R_100'], magicDominanceDiffThreshold: '0', magicMinAccuracy: '60', isN3MasterEnabled: false, dexTickCount: '1000', dexAnalysisMode: 'even_odd', dexPatternMinLen: '2', dexPatternMaxLen: '4', dexTargetStreak: '5', dexMatchDigit: '0', dexDirection: 'even', dexBarrier: '4', dexMatchPeakDigits: '1'
};

const DEFAULT_EXECUTION_SETTINGS: ExecutionSettings = {
  stake: '0.35', ticks: '1', martingale: '2.1', takeProfit: '15', stopLoss: '30', maxMartingale: '10', maxMartingaleAction: 'reset', isVirtualShiftsEnabled: false, virtualShifts: '2', tradeOver: true, tradeUnder: true, consecutiveCount: '1', delayTicks: '0', virtualLoss: '0', tickSample: '100', digitsToAnalyze: '1', singleMartingale: false, entryDigits: '', continuityDiffThreshold: '0', isAutoMartingaleEnabled: false, isHunterCountEnabled: false, hunterCount: '3', isRecoveryDigitEnabled: false, overRecoveryBarrier: '4', underRecoveryBarrier: '5', isRecoveryBarrierEnabled: false, recoveryBarrierDirection: 'over', recoveryBarrierValue: '4', isRatioRecoveryEnabled: false, ratioConsecutivesToSwitch: '3', ratioStepRecovery: '3'
};

const DEFAULT_SESSION_PROTOCOL: SessionProtocolSettings = {
  isSaveSettingsEnabled: false, isAutoRefreshEnabled: false, refreshInterval: '30', refreshUnit: 'min', cumulativeProfit: 0, cumulativeLoss: 0, sessionCount: 0, isDailyTargetEnabled: false, dailyTargetAmount: '10'
};

const DEFAULT_TOTAL_PNL_STATE: TotalPnlState = {
  isEnabled: false,
  totalPnl: 0,
  sessionCount: 0,
  tpHits: 0,
  slHits: 0,
  maxConsecutive: 0,
  targetAmount: '',
  resetDurationMinutes: '5',
  resetEndsAt: null,
  resumeMonitoring: false,
  resumeMonitoringDex: false,
};

export function DerivProvider({ children }: { children: React.ReactNode }) {
  const [isInitializing, setIsInitializing] = useState(true);
  const [isAuthorizing, setIsAuthorizing] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const [activeRobotId, setActiveRobotId] = useState<RobotId>('calculation_dex');
  const [history, setHistory] = useState<TradeHistoryItem[]>([]);
  const [currentMartingaleLevel, setCurrentMartingaleLevel] = useState<number>(0);
  const [isMonitoring, setIsMonitoring] = useState<boolean>(false);
  const [selectedSymbol, setSelectedSymbol] = useState<string>('R_10');
  const [strategyType, setStrategyType] = useState<StrategyType>('even_odd');
  const [authState, setAuthState] = useState<AuthState>({ 
    isLoggedIn: false, isAdmin: false, accounts: [], activeAccountIndex: 0 
  });
  const [markets, setMarkets] = useState<MarketSymbol[]>(FALLBACK_MARKETS);
  const [currentTicks, setCurrentTicks] = useState<Tick[]>([]);
  const [strategyParams, setStrategyParams] = useState<StrategyParams>(DEFAULT_STRATEGY_PARAMS);
  const [executionSettings, setExecutionSettings] = useState<ExecutionSettings>(DEFAULT_EXECUTION_SETTINGS);
  const [sessionProtocol, setSessionProtocol] = useState<SessionProtocolSettings>(DEFAULT_SESSION_PROTOCOL);
  const [savedTokens, setSavedTokens] = useState<SavedToken[]>([]);
  
  const [isAutoTrading, setIsAutoTrading] = useState(false);
  const [isBotEnabled, setIsBotEnabled] = useState(false);
  const [isHunterEnabled, setIsHunterEnabled] = useState(false);
  const [isHunterActive, setIsHunterActive] = useState(false);
  const [terminalMessage, setTerminalMessage] = useState<any>(null);

  const [historicalAnalysis, setHistoricalAnalysis] = useState<HistoricalAnalysisResult | null>(null);
  const [isAnalyzingDex, setIsAnalyzingDex] = useState(false);
  const [isMonitoringDex, setIsMonitoringDex] = useState(false);

  // Virtual Shifts State Node (Calculation Dex)
  const [consecutiveRealLosses, setConsecutiveRealLosses] = useState(0);
  const [isVirtualShifted, setIsVirtualShifted] = useState(false);
  const [dexHunterCount, setDexHunterCount] = useState(0);

  // Network Strength & Auto-Recovery State
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [networkGlitch, setNetworkGlitch] = useState(false);
  const [networkStrength, setNetworkStrength] = useState<number>(0);
  const [networkLatencyMs, setNetworkLatencyMs] = useState<number | null>(null);
  const [networkQuality, setNetworkQuality] = useState<'excellent' | 'good' | 'fair' | 'poor' | 'offline'>('offline');
  const [refreshCountdown, setRefreshCountdown] = useState<number | null>(null);
  const [tradeTimer, setTradeTimer] = useState<{ accumulatedMs: number; startedAt: number | null }>({
    accumulatedMs: 0,
    startedAt: null,
  });
  const [ratioRecoveryState, setRatioRecoveryState] = useState<RatioRecoveryState>(DEFAULT_RATIO_RECOVERY_STATE);
  const [totalPnlState, setTotalPnlState] = useState<TotalPnlState>(DEFAULT_TOTAL_PNL_STATE);
  const [payoutChecklist, setPayoutChecklist] = useState<Record<string, PayoutChecklistEntry>>({});
  const [contractYields, setContractYields] = useState<Record<string, number>>({});
  const [dynamicPayout, setDynamicPayout] = useState<number | null>(null);
  const [dynamicOverPayout, setDynamicOverPayout] = useState<number | null>(null);
  const [dynamicUnderPayout, setDynamicUnderPayout] = useState<number | null>(null);
  const [dynamicOverPayouts, setDynamicOverPayouts] = useState<Record<number, number>>({});
  const [dynamicUnderPayouts, setDynamicUnderPayouts] = useState<Record<number, number>>({});
  const [marketPipSizes, setMarketPipSizes] = useState<Record<string, number>>({});

  const ws = useRef<WebSocket | null>(null);
  const pingIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const settingsRef = useRef(executionSettings);
  const historyRef = useRef(history);
  const pendingTradesRef = useRef<TradeHistoryItem[]>([]);
  const patRef = useRef<string | null>(null);
  const selectedSymbolRef = useRef(selectedSymbol);
  const activeRobotIdRef = useRef(activeRobotId);
  const consecutiveRealLossesRef = useRef(0);
  const isVirtualShiftedRef = useRef(false);
  const dexHunterCountRef = useRef(0);
  const isHunterActiveRef = useRef(false);
  const isLastTradeHunterRef = useRef(false);
  const lastHunterTradeRef = useRef<{ type: string; barrier?: number } | null>(null);
  const lastHunterMatchTargetsRef = useRef<number[]>([]);
  const balanceRef = useRef(authState.balance || 0);
  const lastDigitMatchEpochRef = useRef<string | number | null>(null);
  const lastAiTradeEpochRef = useRef<string | number | null>(null);
  const lastDexEpochRef = useRef<string | number | null>(null);
  const lastMagicBoxEpochRef = useRef<string | number | null>(null);
  const isAutoTradingRef = useRef(false);
  const isUnloadingRef = useRef(false);
  const activeTradeControllersRef = useRef<Set<AbortController>>(new Set());

  // Ping / Recovery Refs
  const pingSentAtRef = useRef<number | null>(null);
  const missedPongsRef = useRef<number>(0);
  const lastMessageAtRef = useRef<number>(0);
  const connectTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const isConnectingWsRef = useRef<boolean>(false);
  const isIntentionalCloseRef = useRef<boolean>(false);
  const activeAccountIdRef = useRef<string | null>(null);
  const failedReconnectAttemptsRef = useRef<number>(0);
  const disconnectedAtRef = useRef<number | null>(null);
  const hasCeasedCompletelyRef = useRef<boolean>(false);
  const isRecoveringReloadRef = useRef<boolean>(false);
  const isProbingRecoveryRef = useRef<boolean>(false);

  // State Snapshot Refs for Background Recovery
  const authStateRef = useRef(authState);
  const strategyParamsRef = useRef(strategyParams);
  const strategyTypeRef = useRef(strategyType);
  const isBotEnabledRef = useRef(isBotEnabled);
  const isHunterEnabledRef = useRef(isHunterEnabled);
  const isMonitoringRef = useRef(isMonitoring);
  const isMonitoringDexRef = useRef(isMonitoringDex);
  const currentMartingaleLevelRef = useRef(currentMartingaleLevel);
  const isConnectedRef = useRef(isConnected);
  const tradeTimerRef = useRef(tradeTimer);
  const ratioRecoveryStateRef = useRef<RatioRecoveryState>(ratioRecoveryState);
  const totalPnlStateRef = useRef<TotalPnlState>(totalPnlState);
  const sessionProtocolRef = useRef<SessionProtocolSettings>(sessionProtocol);
  const isSessionResettingRef = useRef<boolean>(false);
  const contractYieldsRef = useRef<Record<string, number>>(contractYields);
  const payoutChecklistRef = useRef<Record<string, PayoutChecklistEntry>>(payoutChecklist);
  const proposalSentAtRef = useRef<Record<string, number>>({});
  const pendingContractMetaRef = useRef<Record<string, { tradeId: string; symbol: string; type: string; contractType: string; barrier?: number; stake: number; preTradeBalance: number; placedAt: number; needsBoundaryAlignment?: boolean; preFetchSeq?: number }>>({});
  const lastTickEpochRef = useRef<number | null>(null);
  const liveTicksRef = useRef<Tick[]>([]);
  const tickSequenceRef = useRef<number>(0);
  const marketPipSizesRef = useRef<Record<string, number>>({});
  const aiSignalLatchRef = useRef<{ over: boolean; under: boolean }>({ over: false, under: false });
  const lastWsBalanceAtRef = useRef<number>(0);
  const backendSyncedSignaturesRef = useRef<Set<string>>(new Set());
  const networkGlitchRef = useRef<boolean>(false);
  const hadNetworkGlitchPauseRef = useRef<boolean>(false);
  const lastTradeDispatchAtRef = useRef<number>(0);
  const lastTradeToastRef = useRef<{ msg: string; at: number }>({ msg: '', at: 0 });
  const wsReqSeqRef = useRef<number>(1000);
  const wsBuySymbolKeyRef = useRef<'symbol' | 'underlying_symbol'>('underlying_symbol');
  const pendingWsBuysRef = useRef<Map<number, { resolve: (val: any) => void; reject: (err: any) => void; timer: ReturnType<typeof setTimeout> }>>(new Map());

  const rejectAllPendingWsBuys = useCallback((reason: string, code = 'SocketClosed') => {
    pendingWsBuysRef.current.forEach((pending) => {
      clearTimeout(pending.timer);
      pending.reject({ isDerivWsError: true, code, message: reason });
    });
    pendingWsBuysRef.current.clear();
  }, []);

  const isChecklistEntryFixed = useCallback((entry?: PayoutChecklistEntry | null): boolean => {
    if (!entry) return false;
    return Boolean(entry.fixed || entry.source === 'manual' || (entry.verified && (entry.verifiedTradesCount || 0) >= 2));
  }, []);

  const RECOVERY_SNAPSHOT_KEY = 'deriv_recovery_snapshot';
  const TRADE_HISTORY_STORAGE_KEY = 'deriv_trade_history';
  const LIVE_TRADING_STATE_KEY = 'deriv_live_trading_state';
  const TRADE_TIMER_STORAGE_KEY = 'deriv_trade_timer';
  const RATIO_RECOVERY_STATE_KEY = 'deriv_ratio_recovery_state';
  const TOTAL_PNL_STORAGE_KEY = 'deriv_total_pnl_state';
  const PAYOUT_CHECKLIST_STORAGE_KEY = 'deriv_payout_checklist';

  const buildLiveTradingSnapshot = useCallback(() => {
    const currentAuth = authStateRef.current;
    const activeAcc = currentAuth.accounts[currentAuth.activeAccountIndex];
    return {
      savedAt: Date.now(),
      selectedSymbol: selectedSymbolRef.current,
      activeRobotId: activeRobotIdRef.current,
      strategyType: strategyTypeRef.current,
      strategyParams: strategyParamsRef.current,
      executionSettings: settingsRef.current,
      isBotEnabled: isBotEnabledRef.current,
      isHunterEnabled: isHunterEnabledRef.current,
      isHunterActive: isHunterActiveRef.current,
      dexHunterCount: dexHunterCountRef.current,
      lastHunterTrade: lastHunterTradeRef.current,
      lastHunterMatchTargets: lastHunterMatchTargetsRef.current,
      isMonitoring: isMonitoringRef.current,
      isMonitoringDex: isMonitoringDexRef.current,
      currentMartingaleLevel: currentMartingaleLevelRef.current,
      consecutiveRealLosses: consecutiveRealLossesRef.current,
      isVirtualShifted: isVirtualShiftedRef.current,
      activeAccountIndex: currentAuth.activeAccountIndex,
      activeAccountId: activeAcc?.account_id,
      tradeTimer: tradeTimerRef.current,
      ratioRecoveryState: ratioRecoveryStateRef.current,
    };
  }, []);

  const writeRecoverySnapshot = useCallback(() => {
    if (typeof window === 'undefined' || isSessionResettingRef.current) return;
    try {
      const liveSnapshot = buildLiveTradingSnapshot();
      const normalizedHistory = historyRef.current.slice(0, 500).map((t) =>
        t.status === 'open' ? { ...t, status: 'nil' as const } : t
      );
      localStorage.setItem(TRADE_HISTORY_STORAGE_KEY, JSON.stringify(normalizedHistory));
      localStorage.setItem(LIVE_TRADING_STATE_KEY, JSON.stringify(liveSnapshot));
      localStorage.setItem(TRADE_TIMER_STORAGE_KEY, JSON.stringify(tradeTimerRef.current));
      localStorage.setItem(RATIO_RECOVERY_STATE_KEY, JSON.stringify(ratioRecoveryStateRef.current));
      sessionStorage.setItem(
        RECOVERY_SNAPSHOT_KEY,
        JSON.stringify({
          ...liveSnapshot,
          history: normalizedHistory,
        })
      );
    } catch (err) {
      console.error('Failed to write recovery snapshot:', err);
    }
  }, [buildLiveTradingSnapshot]);

  const setNetworkGlitchState = useCallback((val: boolean) => {
    networkGlitchRef.current = val;
    setNetworkGlitch(val);
    if (val && (isMonitoringRef.current || isMonitoringDexRef.current)) {
      hadNetworkGlitchPauseRef.current = true;
    } else if (!val && !(isMonitoringRef.current || isMonitoringDexRef.current)) {
      hadNetworkGlitchPauseRef.current = false;
    }
  }, []);

  const updateNetworkMetricsFromLatency = useCallback((latencyMs: number, glitchDetected: boolean = false) => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setNetworkStrength(0);
      setNetworkQuality('offline');
      setNetworkLatencyMs(null);
      setNetworkGlitchState(true);
      return;
    }

    let strength = 98;
    if (latencyMs <= 80) strength = 98;
    else if (latencyMs <= 150) strength = Math.round(97 - ((latencyMs - 80) / 70) * 12);
    else if (latencyMs <= 300) strength = Math.round(84 - ((latencyMs - 150) / 150) * 19);
    else if (latencyMs <= 600) strength = Math.round(64 - ((latencyMs - 300) / 300) * 24);
    else if (latencyMs <= 1500) strength = Math.round(39 - ((latencyMs - 600) / 900) * 24);
    else strength = 10;

    if (glitchDetected) {
      strength = Math.max(8, strength - 20);
    }

    const quality: 'excellent' | 'good' | 'fair' | 'poor' | 'offline' =
      strength >= 80 ? 'excellent' :
      strength >= 60 ? 'good' :
      strength >= 35 ? 'fair' :
      strength > 0 ? 'poor' : 'offline';

    // Slow/low latency only updates strength/quality; glitch is reserved for actual stall/disconnect
    const hasGlitch = glitchDetected;
    setNetworkLatencyMs(latencyMs);
    setNetworkStrength(strength);
    setNetworkQuality(quality);
    setNetworkGlitchState(hasGlitch);

    if (!hasGlitch && hadNetworkGlitchPauseRef.current && (isMonitoringRef.current || isMonitoringDexRef.current)) {
      hadNetworkGlitchPauseRef.current = false;
      toast({
        title: 'Network Restored',
        description: 'Connection stabilized. Resuming trading immediately.',
      });
    }
  }, [setNetworkGlitchState]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const markUnloading = () => {
      isUnloadingRef.current = true;
      isIntentionalCloseRef.current = true;
      activeTradeControllersRef.current.forEach((ctrl) => ctrl.abort());
      activeTradeControllersRef.current.clear();
    };
    window.addEventListener('beforeunload', markUnloading);
    window.addEventListener('pagehide', markUnloading);
    return () => {
      isUnloadingRef.current = true;
      isIntentionalCloseRef.current = true;
      if (pingIntervalRef.current) clearInterval(pingIntervalRef.current);
      if (connectTimeoutRef.current) clearTimeout(connectTimeoutRef.current);
      if (ws.current) {
        ws.current.onclose = null;
        ws.current.onerror = null;
        ws.current.close();
      }
      activeTradeControllersRef.current.forEach((ctrl) => ctrl.abort());
      activeTradeControllersRef.current.clear();
      window.removeEventListener('beforeunload', markUnloading);
      window.removeEventListener('pagehide', markUnloading);
    };
  }, []);

  const getSessionToken = useCallback(() => {
    if (patRef.current) return patRef.current;
    if (typeof window !== 'undefined') {
      return sessionStorage.getItem('deriv_pat_session');
    }
    return null;
  }, []);

  const SAVED_PREFERENCES_KEY = 'deriv_saved_preferences';

  const writeSavedSettingsSnapshot = useCallback((overrides?: {
    auth?: AuthState;
    symbol?: string;
    robotId?: RobotId;
    stratType?: StrategyType;
    stratParams?: StrategyParams;
    execSettings?: ExecutionSettings;
    botEnabled?: boolean;
    hunterEnabled?: boolean;
  }) => {
    if (typeof window === 'undefined') return;
    const authSnapshot = overrides?.auth ?? authState;
    const activeAcc = authSnapshot.accounts[authSnapshot.activeAccountIndex];
    const stratParamsSnapshot = overrides?.stratParams ?? strategyParams;
    const execSnapshot = overrides?.execSettings ?? executionSettings;
    const prefs = {
      selectedSymbol: overrides?.symbol ?? selectedSymbol,
      activeRobotId: overrides?.robotId ?? activeRobotId,
      strategyType: overrides?.stratType ?? strategyType,
      strategyParams: stratParamsSnapshot,
      executionSettings: execSnapshot,
      isBotEnabled: overrides?.botEnabled ?? isBotEnabled,
      isHunterEnabled: overrides?.hunterEnabled ?? isHunterEnabled,
      activeAccountId: activeAcc?.account_id,
      activeAccountIndex: authSnapshot.activeAccountIndex,
      isVirtual: activeAcc?.is_virtual ?? authSnapshot.isVirtual,
    };
    localStorage.setItem('deriv_strategy', JSON.stringify(stratParamsSnapshot));
    localStorage.setItem('deriv_execution', JSON.stringify(execSnapshot));
    localStorage.setItem(SAVED_PREFERENCES_KEY, JSON.stringify(prefs));
  }, [authState, selectedSymbol, activeRobotId, strategyType, strategyParams, executionSettings, isBotEnabled, isHunterEnabled]);

  const clearSavedSettingsSnapshot = useCallback(() => {
    if (typeof window === 'undefined') return;
    localStorage.removeItem('deriv_strategy');
    localStorage.removeItem('deriv_execution');
    localStorage.removeItem(SAVED_PREFERENCES_KEY);
  }, []);

  // Function Declarations
  const switchAccount = useCallback(async (index: number) => {
    const acc = authState.accounts[index];
    if (acc) {
      isUnloadingRef.current = true;
      isIntentionalCloseRef.current = true;
      sessionStorage.removeItem(RECOVERY_SNAPSHOT_KEY);
      activeTradeControllersRef.current.forEach((ctrl) => ctrl.abort());
      activeTradeControllersRef.current.clear();
      const nextAuth: AuthState = {
        ...authState,
        activeAccountIndex: index,
        isVirtual: acc.is_virtual,
        balance: acc.balance,
        currency: acc.currency
      };
      setAuthState(nextAuth);
      localStorage.setItem('deriv_auth', JSON.stringify(nextAuth));
      try {
        const rawLive = localStorage.getItem(LIVE_TRADING_STATE_KEY);
        if (rawLive) {
          const parsedLive = JSON.parse(rawLive);
          localStorage.setItem(LIVE_TRADING_STATE_KEY, JSON.stringify({
            ...parsedLive,
            activeAccountIndex: index,
            activeAccountId: acc.account_id,
          }));
        }
      } catch {}
      if (sessionProtocol.isSaveSettingsEnabled) {
        writeSavedSettingsSnapshot({ auth: nextAuth });
      }
      window.location.reload();
    }
  }, [authState, sessionProtocol.isSaveSettingsEnabled, writeSavedSettingsSnapshot]);

  const removeSavedToken = useCallback((token: string) => {
    setSavedTokens(prev => {
      const filtered = prev.filter(t => t.token !== token);
      localStorage.setItem('deriv_saved_tokens', JSON.stringify(filtered));
      return filtered;
    });
  }, []);

  useEffect(() => {
    settingsRef.current = executionSettings;
  }, [executionSettings]);

  useEffect(() => {
    historyRef.current = history;
  }, [history]);

  useEffect(() => {
    selectedSymbolRef.current = selectedSymbol;
  }, [selectedSymbol]);

  useEffect(() => {
    activeRobotIdRef.current = activeRobotId;
  }, [activeRobotId]);

  useEffect(() => {
    if (!executionSettings.isVirtualShiftsEnabled) {
      consecutiveRealLossesRef.current = 0;
      isVirtualShiftedRef.current = false;
      setConsecutiveRealLosses(0);
      setIsVirtualShifted(false);
    }
  }, [executionSettings.isVirtualShiftsEnabled]);

  useEffect(() => {
    balanceRef.current = authState.balance || 0;
  }, [authState.balance]);

  useEffect(() => {
    authStateRef.current = authState;
  }, [authState]);

  useEffect(() => {
    strategyParamsRef.current = strategyParams;
  }, [strategyParams]);

  useEffect(() => {
    strategyTypeRef.current = strategyType;
  }, [strategyType]);

  useEffect(() => {
    isBotEnabledRef.current = isBotEnabled;
  }, [isBotEnabled]);

  useEffect(() => {
    isHunterEnabledRef.current = isHunterEnabled;
    if (!isHunterEnabled) {
      isHunterActiveRef.current = false;
      setIsHunterActive(false);
      isLastTradeHunterRef.current = false;
      dexHunterCountRef.current = 0;
      setDexHunterCount(0);
    }
  }, [isHunterEnabled]);

  useEffect(() => {
    isMonitoringRef.current = isMonitoring;
  }, [isMonitoring]);

  useEffect(() => {
    isMonitoringDexRef.current = isMonitoringDex;
  }, [isMonitoringDex]);

  useEffect(() => {
    currentMartingaleLevelRef.current = currentMartingaleLevel;
  }, [currentMartingaleLevel]);

  useEffect(() => {
    ratioRecoveryStateRef.current = ratioRecoveryState;
  }, [ratioRecoveryState]);

  const syncDynamicPayoutIndicators = useCallback((symbol: string, contractType: string, barrier: number | undefined, yieldRatio: number) => {
    const cleanType = String(contractType || '').toUpperCase().replace(/^DIGIT/, '');
    const normalizedContract = cleanType.startsWith('DIGIT') ? cleanType : `DIGIT${cleanType}`;
    const yieldKey = getContractYieldKey(normalizedContract, barrier);
    const fullKey = `${symbol}_${yieldKey}`;

    const nextYields = { ...contractYieldsRef.current, [fullKey]: yieldRatio };
    contractYieldsRef.current = nextYields;
    setContractYields(nextYields);

    if (symbol === selectedSymbolRef.current) {
      const baseStakeVal = Math.max(0.35, parseFloat(settingsRef.current.stake || '0.35') || 0.35);
      const scaledPayout = Number((baseStakeVal * (1 + yieldRatio)).toFixed(4));
      setDynamicPayout(scaledPayout);
      const bNum = barrier !== undefined ? parseInt(String(barrier), 10) : NaN;
      if (normalizedContract === 'DIGITOVER' && !Number.isNaN(bNum)) {
        setDynamicOverPayout(scaledPayout);
        setDynamicOverPayouts((prev) => ({ ...prev, [bNum]: scaledPayout }));
      } else if (normalizedContract === 'DIGITUNDER' && !Number.isNaN(bNum)) {
        setDynamicUnderPayout(scaledPayout);
        setDynamicUnderPayouts((prev) => ({ ...prev, [bNum]: scaledPayout }));
      }
    }
  }, []);

  const persistPayoutChecklist = useCallback((nextMap: Record<string, PayoutChecklistEntry>) => {
    payoutChecklistRef.current = nextMap;
    setPayoutChecklist(nextMap);
    if (typeof window !== 'undefined' && !isSessionResettingRef.current) {
      try {
        localStorage.setItem(PAYOUT_CHECKLIST_STORAGE_KEY, JSON.stringify(nextMap));
      } catch (err) {
        console.error('Failed to persist payout checklist:', err);
      }
    }
  }, []);

  const syncChecklistToBackend = useCallback((payload: {
    symbol: string;
    contractType: string;
    barrier?: number;
    stake: number;
    profit?: number;
    totalPayout?: number;
    appProfit?: number;
    contractId?: string | number;
    source: PayoutChecklistSource;
  }) => {
    if (typeof window === 'undefined' || isUnloadingRef.current || isSessionResettingRef.current) return;
    if (IS_STATIC_HOST) return;
    if (payload.source === 'deriv_proposal') return;

    const sig = `${payload.symbol}:${payload.contractType}:${payload.barrier ?? 'none'}:${payload.contractId ?? 'na'}:${payload.profit ?? 'na'}:${payload.totalPayout ?? 'na'}:${payload.appProfit ?? 'na'}:${payload.source}`;
    if (backendSyncedSignaturesRef.current.has(sig)) return;
    backendSyncedSignaturesRef.current.add(sig);
    if (backendSyncedSignaturesRef.current.size > 300) {
      backendSyncedSignaturesRef.current.clear();
    }

    const sessionToken = getSessionToken();
    fetch('/api/deriv/payout-checklist', {
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
      },
      body: JSON.stringify({
        action: 'record',
        symbol: payload.symbol,
        contract_type: payload.contractType,
        barrier: payload.barrier,
        stake: payload.stake,
        profit: payload.profit,
        total_payout: payload.totalPayout,
        app_profit: payload.appProfit,
        contract_id: payload.contractId,
        source: payload.source,
      }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data?.ok || !data.entry) return;
        const serverEntry = data.entry as PayoutChecklistEntry;
        if (serverEntry.key && Number.isFinite(serverEntry.payoutRatio) && serverEntry.payoutRatio > 0.01) {
          const nextMap = { ...payoutChecklistRef.current, [serverEntry.key]: serverEntry };
          payoutChecklistRef.current = nextMap;
          setPayoutChecklist(nextMap);
          try {
            localStorage.setItem(PAYOUT_CHECKLIST_STORAGE_KEY, JSON.stringify(nextMap));
          } catch {}
          syncDynamicPayoutIndicators(
            serverEntry.symbol,
            serverEntry.contractType,
            serverEntry.barrier,
            serverEntry.payoutRatio
          );
        }
      })
      .catch(() => {
        // Non-fatal background sync
      });
  }, [getSessionToken, syncDynamicPayoutIndicators]);

  const upsertPayoutChecklistEntry = useCallback((params: {
    symbol: string;
    contractType: string;
    barrier?: number;
    stake: number;
    settlementProfit: number;
    settlementPayout: number;
    payoutRatio: number;
    source: PayoutChecklistSource;
    lastContractId?: string | number;
    lastAppProfit?: number;
    settlementSynced?: boolean;
    skipBackendSync?: boolean;
  }) => {
    const clean = String(params.contractType || '').toUpperCase().replace(/^DIGIT/, '');
    const normalizedContract = clean.startsWith('DIGIT') ? clean : `DIGIT${clean}`;
    const yieldKey = getContractYieldKey(normalizedContract, params.barrier);
    const key = `${params.symbol}_${yieldKey}`;
    const existing = payoutChecklistRef.current[key];
    const ratio = Math.round(params.payoutRatio * 10000) / 10000;
    if (!Number.isFinite(ratio) || ratio <= 0.01) return;

    const isProposalOnly = params.source === 'deriv_proposal';
    const hasLockedOrSettled = existing && (
      existing.fixed ||
      existing.source === 'manual' ||
      existing.source === 'deriv_settlement' ||
      existing.source === 'deriv_contract' ||
      existing.source === 'deriv_balance'
    );

    // Keep fixed / verified contract payout intact across noisy proposals
    if (isProposalOnly && hasLockedOrSettled) {
      syncDynamicPayoutIndicators(params.symbol, normalizedContract, params.barrier, existing.payoutRatio);
      return;
    }

    // Once fixed from the first 1-2 trades (or manual), keep the contract payout permanently locked
    if (isChecklistEntryFixed(existing) && params.source !== 'manual') {
      syncDynamicPayoutIndicators(params.symbol, normalizedContract, params.barrier, existing.payoutRatio);
      return;
    }

    const isVerifiedSource = params.source !== 'deriv_proposal';
    const isNewContractCount =
      isVerifiedSource &&
      params.lastContractId !== undefined &&
      String(params.lastContractId) !== String(existing?.lastContractId || '');

    const prevCount = existing?.verifiedTradesCount || 0;
    const nextCount = isVerifiedSource
      ? (existing ? (isNewContractCount ? prevCount + 1 : Math.max(1, prevCount)) : 1)
      : prevCount;
    const isNowFixed = params.source === 'manual' || (isVerifiedSource && nextCount >= 2) || Boolean(existing?.fixed);

    const nextEntry: PayoutChecklistEntry = {
      key,
      symbol: params.symbol,
      contractType: normalizedContract,
      barrier: params.barrier,
      label: formatContractLabel(normalizedContract, params.barrier),
      lastStake: Math.round(params.stake * 100) / 100,
      lastSettlementProfit: Math.round(params.settlementProfit * 100) / 100,
      lastSettlementPayout: Math.round(params.settlementPayout * 100) / 100,
      payoutRatio: ratio,
      payoutPercent: Math.round(ratio * 10000) / 100,
      source: params.source,
      verified: isVerifiedSource || Boolean(existing?.verified),
      verifiedTradesCount: nextCount,
      fixed: isNowFixed,
      lastContractId: params.lastContractId ?? existing?.lastContractId,
      lastAppProfit: params.lastAppProfit ?? existing?.lastAppProfit,
      settlementSynced: params.settlementSynced ?? existing?.settlementSynced,
      updatedAt: Date.now(),
    };

    persistPayoutChecklist({ ...payoutChecklistRef.current, [key]: nextEntry });
    syncDynamicPayoutIndicators(params.symbol, normalizedContract, params.barrier, ratio);
    if (isVerifiedSource && !params.skipBackendSync) {
      syncChecklistToBackend({
        symbol: params.symbol,
        contractType: normalizedContract,
        barrier: params.barrier,
        stake: params.stake,
        profit: params.source === 'deriv_settlement' ? params.settlementProfit : undefined,
        totalPayout: params.settlementPayout,
        appProfit: params.lastAppProfit,
        contractId: params.lastContractId,
        source: params.source,
      });
    }
  }, [persistPayoutChecklist, syncDynamicPayoutIndicators, syncChecklistToBackend, isChecklistEntryFixed]);

  const getContractYield = useCallback((type: string, barrier?: number | string): number => {
    const sym = selectedSymbolRef.current || 'R_10';
    const key = getContractYieldKey(type, barrier);

    const checklistEntry = payoutChecklistRef.current[`${sym}_${key}`];
    if (checklistEntry && Number.isFinite(checklistEntry.payoutRatio) && checklistEntry.payoutRatio > 0.01) {
      return checklistEntry.payoutRatio;
    }

    const liveYield = contractYieldsRef.current[`${sym}_${key}`];
    if (liveYield !== undefined && Number.isFinite(liveYield) && liveYield > 0.01) {
      return liveYield;
    }

    const clean = String(type || '').toLowerCase().replace(/^digit/, '');
    if (clean.includes('even') || clean.includes('odd')) return TARGET_NET_YIELDS['even_odd'] ?? 0.90;
    if (clean.includes('match')) return TARGET_NET_YIELDS['match_any'] ?? 7.90;
    if (clean.includes('diff')) return TARGET_NET_YIELDS['diff_any'] ?? 0.091;
    if (clean.includes('over')) {
      const bVal = barrier !== undefined && barrier !== '' ? Math.floor(Number(barrier)) : 4;
      const fallback = TARGET_NET_YIELDS[`over_${bVal}`];
      return fallback !== undefined && fallback > 0.01 ? fallback : 0.90;
    }
    if (clean.includes('under')) {
      const bVal = barrier !== undefined && barrier !== '' ? Math.floor(Number(barrier)) : 5;
      const fallback = TARGET_NET_YIELDS[`under_${bVal}`];
      return fallback !== undefined && fallback > 0.01 ? fallback : 0.90;
    }
    return 0.90;
  }, []);

  const fetchProposal = useCallback((type: string, barrier?: number) => {
    if (!ws.current || ws.current.readyState !== WebSocket.OPEN) return;
    const sym = selectedSymbolRef.current || 'R_10';
    const clean = String(type || '').toUpperCase().replace(/^DIGIT/, '');
    const contractType = clean.startsWith('DIGIT') ? clean : `DIGIT${clean}`;
    const needsBarrier = ['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF'].includes(contractType);

    let barrierNum: number | undefined;
    if (needsBarrier) {
      const parsed = barrier !== undefined ? Number(barrier) : NaN;
      if (!Number.isFinite(parsed)) return;
      barrierNum = Math.floor(parsed);
      if (contractType === 'DIGITOVER' && (barrierNum < 0 || barrierNum > 8)) return;
      if (contractType === 'DIGITUNDER' && (barrierNum < 1 || barrierNum > 9)) return;
      if ((contractType === 'DIGITMATCH' || contractType === 'DIGITDIFF') && (barrierNum < 0 || barrierNum > 9)) return;
    }

    const yieldKey = getContractYieldKey(contractType, barrierNum);
    const cacheKey = `${sym}_${yieldKey}`;
    const now = Date.now();
    if (now - (proposalSentAtRef.current[cacheKey] || 0) < 1500) return;
    proposalSentAtRef.current[cacheKey] = now;

    try {
      ws.current.send(JSON.stringify({
        proposal: 1,
        amount: 1,
        basis: 'stake',
        contract_type: contractType,
        currency: authStateRef.current.currency || 'USD',
        duration: 1,
        duration_unit: 't',
        symbol: sym,
        ...(needsBarrier && barrierNum !== undefined ? { barrier: String(barrierNum) } : {}),
      }));
    } catch (err) {
      console.warn('Deriv proposal fetch error:', err);
    }
  }, []);

  useEffect(() => {
    isConnectedRef.current = isConnected;
    if (!isConnected) {
      lastDexEpochRef.current = null;
      lastDigitMatchEpochRef.current = null;
      lastAiTradeEpochRef.current = null;
      lastMagicBoxEpochRef.current = null;
      lastTickEpochRef.current = null;
      proposalSentAtRef.current = {};
    }
  }, [isConnected]);

  useEffect(() => {
    totalPnlStateRef.current = totalPnlState;
  }, [totalPnlState]);

  const completeTotalPnlResetCooldown = useCallback((resumeTrading: boolean = true) => {
    const prev = totalPnlStateRef.current;
    if (!prev.resetEndsAt && !prev.resumeMonitoring && !prev.resumeMonitoringDex) return;

    const cleared: TotalPnlState = {
      ...prev,
      totalPnl: 0,
      sessionCount: 0,
      tpHits: 0,
      slHits: 0,
      maxConsecutive: 0,
      resetEndsAt: null,
      resumeMonitoring: false,
      resumeMonitoringDex: false,
    };
    totalPnlStateRef.current = cleared;
    setTotalPnlState(cleared);

    const nextProto: SessionProtocolSettings = {
      ...sessionProtocolRef.current,
      cumulativeProfit: 0,
      cumulativeLoss: 0,
      sessionCount: 0,
    };
    sessionProtocolRef.current = nextProto;
    setSessionProtocol(nextProto);

    historyRef.current = [];
    setHistory([]);
    currentMartingaleLevelRef.current = 0;
    setCurrentMartingaleLevel(0);
    consecutiveRealLossesRef.current = 0;
    setConsecutiveRealLosses(0);
    isVirtualShiftedRef.current = false;
    setIsVirtualShifted(false);
    isHunterActiveRef.current = false;
    setIsHunterActive(false);
    isLastTradeHunterRef.current = false;
    lastHunterTradeRef.current = null;
    lastHunterMatchTargetsRef.current = [];
    dexHunterCountRef.current = 0;
    setDexHunterCount(0);
    ratioRecoveryStateRef.current = { ...DEFAULT_RATIO_RECOVERY_STATE };
    setRatioRecoveryState(DEFAULT_RATIO_RECOVERY_STATE);
    pendingTradesRef.current = [];
    isAutoTradingRef.current = false;
    setIsAutoTrading(false);
    lastDexEpochRef.current = null;
    lastDigitMatchEpochRef.current = null;
    lastAiTradeEpochRef.current = null;
    lastMagicBoxEpochRef.current = null;

    const shouldResumeMonitoring = resumeTrading && prev.isEnabled && prev.resumeMonitoring && authStateRef.current.isLoggedIn;
    const shouldResumeDex = resumeTrading && prev.isEnabled && prev.resumeMonitoringDex && authStateRef.current.isLoggedIn;
    const resuming = shouldResumeMonitoring || shouldResumeDex;

    const freshTimer = resuming
      ? { accumulatedMs: 0, startedAt: Date.now() }
      : { accumulatedMs: 0, startedAt: null };
    tradeTimerRef.current = freshTimer;
    setTradeTimer(freshTimer);

    if (typeof window !== 'undefined') {
      try {
        if (cleared.isEnabled) {
          localStorage.setItem(TOTAL_PNL_STORAGE_KEY, JSON.stringify(cleared));
        } else {
          localStorage.removeItem(TOTAL_PNL_STORAGE_KEY);
        }
        localStorage.setItem('deriv_protocol', JSON.stringify(nextProto));
        localStorage.removeItem(TRADE_HISTORY_STORAGE_KEY);
        localStorage.removeItem(RATIO_RECOVERY_STATE_KEY);
        if (resuming) {
          localStorage.setItem(TRADE_TIMER_STORAGE_KEY, JSON.stringify(freshTimer));
        } else {
          localStorage.removeItem(TRADE_TIMER_STORAGE_KEY);
        }
      } catch (err) {
        console.error('Failed to persist completed Total PnL cooldown reset:', err);
      }
    }

    if (shouldResumeMonitoring) {
      isMonitoringRef.current = true;
      setIsMonitoring(true);
    }
    if (shouldResumeDex) {
      isMonitoringDexRef.current = true;
      setIsMonitoringDex(true);
    }

    if (resuming) {
      toast({
        title: 'Reset Countdown Complete',
        description: 'Total PnL reset to $0.00. Resuming market trading with your saved settings.',
      });
    } else {
      toast({
        title: 'Total PnL Reset Complete',
        description: 'Total PnL and max consecutive count have been reset to zero.',
      });
    }
  }, []);

  useEffect(() => {
    if (isInitializing || totalPnlState.resetEndsAt === null) return;
    if (Date.now() >= totalPnlState.resetEndsAt) {
      completeTotalPnlResetCooldown(true);
      return;
    }
    const interval = setInterval(() => {
      const endsAt = totalPnlStateRef.current.resetEndsAt;
      if (endsAt !== null && Date.now() >= endsAt) {
        clearInterval(interval);
        completeTotalPnlResetCooldown(true);
      }
    }, 500);
    return () => clearInterval(interval);
  }, [totalPnlState.resetEndsAt, isInitializing, completeTotalPnlResetCooldown]);

  useEffect(() => {
    sessionProtocolRef.current = sessionProtocol;
  }, [sessionProtocol]);

  const handleSelfSettlement = useCallback((tick: Tick, targetTradeIds?: string[]) => {
    if (isSessionResettingRef.current) return;
    const pendingTrades = targetTradeIds && targetTradeIds.length > 0
      ? pendingTradesRef.current.filter((t) => targetTradeIds.includes(t.id))
      : pendingTradesRef.current.filter(
          (t) => !t.waitingForEntryAlignment && (t.minExitEpoch === undefined || tick.epoch > t.minExitEpoch)
        );
    if (pendingTrades.length === 0) return;

    const settledIds = new Set(pendingTrades.map((t) => t.id));
    Object.keys(pendingContractMetaRef.current).forEach((cidKey) => {
      if (settledIds.has(pendingContractMetaRef.current[cidKey].tradeId)) {
        pendingContractMetaRef.current[cidKey].needsBoundaryAlignment = false;
      }
    });

    let totalBatchProfit = 0;
    let totalBatchStake = 0;
    let anyWon = false;
    let newBalance = balanceRef.current || 0;
    const activeSym = selectedSymbolRef.current;

    const results = pendingTrades.map(trade => {
      const syncedRatio = getContractYield(trade.type, trade.barrier);
      const ratioToUse =
        syncedRatio > 0.01
          ? syncedRatio
          : (trade.payoutRatioUsed && trade.payoutRatioUsed > 0.01 ? trade.payoutRatioUsed : syncedRatio);
      const resolvedPip = tick.pip_size ?? marketPipSizesRef.current[activeSym];
      const result = settleSimulatedTrade(trade, tick.quote, newBalance, activeSym, ratioToUse, resolvedPip);
      if (result.won) anyWon = true;

      if (!trade.is_virtual_trade) {
        totalBatchProfit += result.profit;
        totalBatchStake += trade.stake;
        newBalance = result.newBalance;
      }

      return {
        id: trade.id,
        status: result.won ? 'won' as const : 'lost' as const,
        profit: result.profit,
        exit_tick: tick.quote,
        derivSynced: !trade.is_virtual_trade,
        payoutRatioUsed: ratioToUse,
      };
    });

    const sessionProfitBefore = historyRef.current
      .filter(t => !t.is_virtual_trade && t.status !== 'nil' && t.status !== 'open')
      .reduce((acc, t) => acc + (t.profit || 0), 0);

    const settledHistory = historyRef.current.map(t => {
      const update = results.find(r => r.id === t.id);
      return update ? { ...t, ...update } : t;
    });
    historyRef.current = settledHistory;
    setHistory(prev => prev.map(t => {
      const update = results.find(r => r.id === t.id);
      return update ? { ...t, ...update } : t;
    }));

    const sessionMaxConsecutive = calcMaxConsecutiveLosses(settledHistory);
    if (
      totalPnlStateRef.current.isEnabled &&
      pendingTrades.some(t => !t.is_virtual_trade) &&
      sessionMaxConsecutive > totalPnlStateRef.current.maxConsecutive
    ) {
      const updatedMaxPnl: TotalPnlState = {
        ...totalPnlStateRef.current,
        maxConsecutive: sessionMaxConsecutive,
      };
      totalPnlStateRef.current = updatedMaxPnl;
      setTotalPnlState(updatedMaxPnl);
      if (typeof window !== 'undefined' && !isSessionResettingRef.current) {
        try {
          localStorage.setItem(TOTAL_PNL_STORAGE_KEY, JSON.stringify(updatedMaxPnl));
        } catch {}
      }
    }

    const isDex = activeRobotIdRef.current === 'calculation_dex';
    const isAiTrade = activeRobotIdRef.current === 'ai_trade';
    const isVirtualShiftRobot = isDex || isAiTrade;
    const parsedMaxM = parseInt(settingsRef.current.maxMartingale || '0', 10);
    const maxM = Number.isFinite(parsedMaxM) && parsedMaxM > 0 ? parsedMaxM : 0;
    const dexMaxMtgAction: 'reset' | 'stop' = settingsRef.current.maxMartingaleAction === 'stop' ? 'stop' : 'reset';
    let hitDexMaxMartingale = false;
    let dexMaxMartingaleCount = 0;

    const updateMartingaleLevel = (next: number) => {
      currentMartingaleLevelRef.current = next;
      setCurrentMartingaleLevel(next);
    };
    const advanceMartingaleLevel = (limit: number): boolean => {
      const next = currentMartingaleLevelRef.current + 1;
      if (isDex && limit > 0 && next >= limit) {
        hitDexMaxMartingale = true;
        dexMaxMartingaleCount = next;
        updateMartingaleLevel(0);
        return true;
      }
      const wrapped = !isDex && limit > 0 && next > limit ? 0 : next;
      updateMartingaleLevel(wrapped);
      return false;
    };

    // Protocol State Machine
    const lastTrade = pendingTrades[0];
    if (lastTrade) {
      const won = anyWon;
      
      if (isVirtualShiftRobot && settingsRef.current.isVirtualShiftsEnabled) {
        // VIRTUAL SHIFTS LOGIC (Calculation Dex & AI Trade)
        if (lastTrade.is_virtual_trade) {
          // Stay in virtual until 1 win; real martingale stays paused and no martingale applies in virtual
          if (won) {
            isVirtualShiftedRef.current = false;
            setIsVirtualShifted(false);
            consecutiveRealLossesRef.current = 0;
            setConsecutiveRealLosses(0);
          }
        } else {
          // Real account trade settled
          if (won) {
            updateMartingaleLevel(0);
            consecutiveRealLossesRef.current = 0;
            setConsecutiveRealLosses(0);
            isVirtualShiftedRef.current = false;
            setIsVirtualShifted(false);
          } else {
            const reachedMax = advanceMartingaleLevel(maxM);
            if (reachedMax) {
              consecutiveRealLossesRef.current = 0;
              setConsecutiveRealLosses(0);
              isVirtualShiftedRef.current = false;
              setIsVirtualShifted(false);
            } else {
              const threshold = Math.max(1, parseInt(settingsRef.current.virtualShifts || '2', 10) || 2);
              const nextLosses = consecutiveRealLossesRef.current + 1;
              if (nextLosses >= threshold) {
                consecutiveRealLossesRef.current = 0;
                setConsecutiveRealLosses(0);
                isVirtualShiftedRef.current = true;
                setIsVirtualShifted(true);
              } else {
                consecutiveRealLossesRef.current = nextLosses;
                setConsecutiveRealLosses(nextLosses);
              }
            }
          }
        }
      } else {
        // STANDARD TRADING LOGIC
        if (won) updateMartingaleLevel(0);
        else advanceMartingaleLevel(maxM);
      }
    }

    const hasRealTrade = pendingTrades.some(t => !t.is_virtual_trade);
    if (hasRealTrade && settingsRef.current.isRatioRecoveryEnabled) {
      if (hitDexMaxMartingale) {
        const freshRatio = { ...DEFAULT_RATIO_RECOVERY_STATE };
        ratioRecoveryStateRef.current = freshRatio;
        setRatioRecoveryState(freshRatio);
        updateMartingaleLevel(0);
      } else {
        const ratioWon = pendingTrades.length === 1 ? anyWon : totalBatchProfit >= 0;
        const nextRatio = stepRatioRecoveryState(ratioRecoveryStateRef.current, {
          won: ratioWon,
          stake: totalBatchStake,
          profit: totalBatchProfit,
          consecutivesToSwitch: parseInt(settingsRef.current.ratioConsecutivesToSwitch || '3', 10) || 3,
          stepRecovery: parseInt(settingsRef.current.ratioStepRecovery || '3', 10) || 3,
        });
        ratioRecoveryStateRef.current = nextRatio;
        setRatioRecoveryState(nextRatio);
        if (nextRatio.mode === 0 && nextRatio.defaultStageLoss === 0) {
          updateMartingaleLevel(0);
        }
      }
    }

    if (hasRealTrade) {
      const sessionNet = sessionProfitBefore + totalBatchProfit;

      const tp = parseFloat(settingsRef.current.takeProfit || '0');
      const sl = parseFloat(settingsRef.current.stopLoss || '0');

      const hitTp = tp > 0 && sessionNet >= tp;
      const hitSl = !hitTp && sl > 0 && sessionNet <= -sl;

      const roundedSessionNet = Math.round((sessionNet + Number.EPSILON) * 1000) / 1000;
      const prevPnlSnapshot = totalPnlStateRef.current;
      const targetNum = parseFloat(prevPnlSnapshot.targetAmount || '0');
      const projectedTotalPnl = Math.round((prevPnlSnapshot.totalPnl + roundedSessionNet + Number.EPSILON) * 1000) / 1000;
      const hitTotalPnlTarget =
        prevPnlSnapshot.isEnabled &&
        !prevPnlSnapshot.resetEndsAt &&
        Number.isFinite(targetNum) &&
        targetNum > 0 &&
        projectedTotalPnl >= targetNum;

      if (hitTotalPnlTarget) {
        activeTradeControllersRef.current.forEach((ctrl) => ctrl.abort());
        activeTradeControllersRef.current.clear();

        const keepMonitoring = isMonitoringRef.current;
        const keepMonitoringDex = isMonitoringDexRef.current;
        const durationMinutes = Math.max(1, parseFloat(prevPnlSnapshot.resetDurationMinutes || '5') || 5);
        const resetEndsAt = Date.now() + Math.round(durationMinutes * 60 * 1000);

        isMonitoringRef.current = false;
        isMonitoringDexRef.current = false;
        setIsMonitoring(false);
        setIsMonitoringDex(false);
        isHunterActiveRef.current = false;
        setIsHunterActive(false);
        isLastTradeHunterRef.current = false;
        lastHunterTradeRef.current = null;
        lastHunterMatchTargetsRef.current = [];
        dexHunterCountRef.current = 0;
        setDexHunterCount(0);
        currentMartingaleLevelRef.current = 0;
        setCurrentMartingaleLevel(0);
        consecutiveRealLossesRef.current = 0;
        setConsecutiveRealLosses(0);
        isVirtualShiftedRef.current = false;
        setIsVirtualShifted(false);
        ratioRecoveryStateRef.current = { ...DEFAULT_RATIO_RECOVERY_STATE };
        setRatioRecoveryState(DEFAULT_RATIO_RECOVERY_STATE);
        historyRef.current = [];
        setHistory([]);
        pendingTradesRef.current = [];
        isAutoTradingRef.current = false;
        setIsAutoTrading(false);

        const idleTimer = { accumulatedMs: 0, startedAt: null };
        tradeTimerRef.current = idleTimer;
        setTradeTimer(idleTimer);

        const currentAuth = authStateRef.current;
        const updatedAccounts = currentAuth.accounts.map((acc, idx) =>
          idx === currentAuth.activeAccountIndex ? { ...acc, balance: newBalance } : acc
        );
        const updatedAuth: AuthState = {
          ...currentAuth,
          accounts: updatedAccounts,
          balance: newBalance,
        };
        setAuthState(updatedAuth);

        const nextTotalPnl: TotalPnlState = {
          ...prevPnlSnapshot,
          isEnabled: true,
          totalPnl: projectedTotalPnl,
          sessionCount: prevPnlSnapshot.sessionCount + 1,
          tpHits: prevPnlSnapshot.tpHits + (hitSl ? 0 : 1),
          slHits: prevPnlSnapshot.slHits + (hitSl ? 1 : 0),
          maxConsecutive: Math.max(prevPnlSnapshot.maxConsecutive, sessionMaxConsecutive),
          resetEndsAt,
          resumeMonitoring: keepMonitoring,
          resumeMonitoringDex: keepMonitoringDex,
        };
        totalPnlStateRef.current = nextTotalPnl;
        setTotalPnlState(nextTotalPnl);

        const prevProto = sessionProtocolRef.current;
        const nextProto: SessionProtocolSettings = {
          ...prevProto,
          cumulativeProfit: !hitSl
            ? Math.round(((prevProto.cumulativeProfit || 0) + Math.max(0, roundedSessionNet) + Number.EPSILON) * 1000) / 1000
            : prevProto.cumulativeProfit || 0,
          cumulativeLoss: hitSl
            ? Math.round(((prevProto.cumulativeLoss || 0) + Math.abs(Math.min(0, roundedSessionNet)) + Number.EPSILON) * 1000) / 1000
            : prevProto.cumulativeLoss || 0,
          sessionCount: nextTotalPnl.sessionCount,
        };
        sessionProtocolRef.current = nextProto;
        setSessionProtocol(nextProto);

        if (typeof window !== 'undefined') {
          try {
            localStorage.setItem(TOTAL_PNL_STORAGE_KEY, JSON.stringify(nextTotalPnl));
            localStorage.setItem('deriv_protocol', JSON.stringify(nextProto));
            localStorage.setItem('deriv_auth', JSON.stringify(updatedAuth));
            localStorage.removeItem(TRADE_HISTORY_STORAGE_KEY);
            localStorage.removeItem(RATIO_RECOVERY_STATE_KEY);
            localStorage.removeItem(TRADE_TIMER_STORAGE_KEY);
          } catch (storageErr) {
            console.error('Failed to persist Total PnL cooldown state:', storageErr);
          }
        }

        const durationLabel = durationMinutes >= 60
          ? `${durationMinutes / 60} ${durationMinutes === 60 ? 'hour' : 'hours'}`
          : `${durationMinutes} ${durationMinutes === 1 ? 'min' : 'mins'}`;
        toast({
          title: 'Total PnL Target Reached · Reset Mode',
          description: `Total PnL reached +$${projectedTotalPnl.toFixed(2)} (target $${targetNum.toFixed(2)}). Pausing for ${durationLabel} before resetting and resuming trading.`,
        });
        return;
      }

      if (hitTp || hitSl) {
        if (!totalPnlStateRef.current.isEnabled) {
          activeTradeControllersRef.current.forEach((ctrl) => ctrl.abort());
          activeTradeControllersRef.current.clear();

          isMonitoringRef.current = false;
          isMonitoringDexRef.current = false;
          setIsMonitoring(false);
          setIsMonitoringDex(false);
          isHunterActiveRef.current = false;
          setIsHunterActive(false);
          isLastTradeHunterRef.current = false;
          dexHunterCountRef.current = 0;
          setDexHunterCount(0);
          pendingTradesRef.current = [];
          isAutoTradingRef.current = false;
          setIsAutoTrading(false);
          setAuthState(prev => ({
            ...prev,
            balance: newBalance,
            accounts: prev.accounts.map((acc, idx) =>
              idx === prev.activeAccountIndex ? { ...acc, balance: newBalance } : acc
            ),
          }));

          setTerminalMessage(
            hitTp
              ? {
                  type: 'tp',
                  title: 'TAKE PROFIT REACHED',
                  description: `Target achieved! Session net profit reached +$${Math.abs(sessionNet).toFixed(2)}. Bot execution has been stopped.`,
                }
              : {
                  type: 'sl',
                  title: 'STOP LOSS TRIGGERED',
                  description: `Stop loss limit reached. Session net loss hit -$${Math.abs(sessionNet).toFixed(2)}. Bot execution has been stopped.`,
                }
          );
          return;
        }

        isSessionResettingRef.current = true;
        isUnloadingRef.current = true;
        isIntentionalCloseRef.current = true;

        activeTradeControllersRef.current.forEach((ctrl) => ctrl.abort());
        activeTradeControllersRef.current.clear();

        if (pingIntervalRef.current) {
          clearInterval(pingIntervalRef.current);
          pingIntervalRef.current = null;
        }
        if (connectTimeoutRef.current) {
          clearTimeout(connectTimeoutRef.current);
          connectTimeoutRef.current = null;
        }
        if (ws.current) {
          ws.current.onclose = null;
          ws.current.onerror = null;
          ws.current.onmessage = null;
          try {
            ws.current.close();
          } catch {}
          ws.current = null;
        }

        const prevPnl = totalPnlStateRef.current;
        const nextTotalPnl: TotalPnlState = {
          ...prevPnl,
          isEnabled: true,
          totalPnl: projectedTotalPnl,
          sessionCount: prevPnl.sessionCount + 1,
          tpHits: prevPnl.tpHits + (hitTp ? 1 : 0),
          slHits: prevPnl.slHits + (hitSl ? 1 : 0),
          maxConsecutive: Math.max(prevPnl.maxConsecutive, sessionMaxConsecutive),
          resetEndsAt: null,
          resumeMonitoring: false,
          resumeMonitoringDex: false,
        };
        totalPnlStateRef.current = nextTotalPnl;
        setTotalPnlState(nextTotalPnl);

        const prevProto = sessionProtocolRef.current;
        const nextProto: SessionProtocolSettings = {
          ...prevProto,
          cumulativeProfit: hitTp
            ? Math.round(((prevProto.cumulativeProfit || 0) + Math.max(0, roundedSessionNet) + Number.EPSILON) * 1000) / 1000
            : prevProto.cumulativeProfit || 0,
          cumulativeLoss: hitSl
            ? Math.round(((prevProto.cumulativeLoss || 0) + Math.abs(Math.min(0, roundedSessionNet)) + Number.EPSILON) * 1000) / 1000
            : prevProto.cumulativeLoss || 0,
          sessionCount: nextTotalPnl.sessionCount,
        };
        sessionProtocolRef.current = nextProto;
        setSessionProtocol(nextProto);

        const keepMonitoring = isMonitoringRef.current;
        const keepMonitoringDex = isMonitoringDexRef.current;
        const keepTrading = keepMonitoring || keepMonitoringDex;
        const freshTimer = keepTrading
          ? { accumulatedMs: 0, startedAt: Date.now() }
          : { accumulatedMs: 0, startedAt: null };

        const currentAuth = authStateRef.current;
        const activeAcc = currentAuth.accounts[currentAuth.activeAccountIndex];
        const updatedAccounts = currentAuth.accounts.map((acc, idx) =>
          idx === currentAuth.activeAccountIndex ? { ...acc, balance: newBalance } : acc
        );
        const updatedAuth: AuthState = {
          ...currentAuth,
          accounts: updatedAccounts,
          balance: newBalance,
        };

        const cleanSnapshot = {
          savedAt: Date.now(),
          reason: hitTp ? ('tp' as const) : ('sl' as const),
          sessionDelta: roundedSessionNet,
          sessionNumber: nextTotalPnl.sessionCount,
          updatedTotalPnl: nextTotalPnl.totalPnl,
          selectedSymbol: selectedSymbolRef.current,
          activeRobotId: activeRobotIdRef.current,
          strategyType: strategyTypeRef.current,
          strategyParams: strategyParamsRef.current,
          executionSettings: settingsRef.current,
          isBotEnabled: isBotEnabledRef.current,
          isHunterEnabled: isHunterEnabledRef.current,
          isMonitoring: keepMonitoring,
          isMonitoringDex: keepMonitoringDex,
          currentMartingaleLevel: 0,
          consecutiveRealLosses: 0,
          isVirtualShifted: false,
          activeAccountIndex: currentAuth.activeAccountIndex,
          activeAccountId: activeAcc?.account_id,
          tradeTimer: freshTimer,
          ratioRecoveryState: { ...DEFAULT_RATIO_RECOVERY_STATE },
        };

        // Reset session-scoped in-memory state
        historyRef.current = [];
        setHistory([]);
        currentMartingaleLevelRef.current = 0;
        setCurrentMartingaleLevel(0);
        consecutiveRealLossesRef.current = 0;
        setConsecutiveRealLosses(0);
        isVirtualShiftedRef.current = false;
        setIsVirtualShifted(false);
        isHunterActiveRef.current = false;
        setIsHunterActive(false);
        isLastTradeHunterRef.current = false;
        lastHunterTradeRef.current = null;
        lastHunterMatchTargetsRef.current = [];
        dexHunterCountRef.current = 0;
        setDexHunterCount(0);
        ratioRecoveryStateRef.current = { ...DEFAULT_RATIO_RECOVERY_STATE };
        setRatioRecoveryState(DEFAULT_RATIO_RECOVERY_STATE);
        tradeTimerRef.current = freshTimer;
        setTradeTimer(freshTimer);
        setAuthState(updatedAuth);
        pendingTradesRef.current = [];
        isAutoTradingRef.current = false;
        setIsAutoTrading(false);

        if (typeof window !== 'undefined') {
          try {
            localStorage.setItem(TOTAL_PNL_STORAGE_KEY, JSON.stringify(nextTotalPnl));
            localStorage.setItem('deriv_protocol', JSON.stringify(nextProto));
            localStorage.setItem('deriv_auth', JSON.stringify(updatedAuth));
            localStorage.removeItem(TRADE_HISTORY_STORAGE_KEY);
            localStorage.removeItem(RATIO_RECOVERY_STATE_KEY);
            if (keepTrading) {
              localStorage.setItem(TRADE_TIMER_STORAGE_KEY, JSON.stringify(freshTimer));
            } else {
              localStorage.removeItem(TRADE_TIMER_STORAGE_KEY);
            }
            localStorage.setItem(LIVE_TRADING_STATE_KEY, JSON.stringify(cleanSnapshot));
            sessionStorage.setItem(
              RECOVERY_SNAPSHOT_KEY,
              JSON.stringify({
                ...cleanSnapshot,
                history: [],
              })
            );
          } catch (storageErr) {
            console.error('Failed to persist session rollover state:', storageErr);
          }

          setTimeout(() => {
            window.location.reload();
          }, 80);
        }
        return;
      }

      if (hitDexMaxMartingale) {
        if (dexMaxMtgAction === 'stop') {
          activeTradeControllersRef.current.forEach((ctrl) => ctrl.abort());
          activeTradeControllersRef.current.clear();

          isMonitoringRef.current = false;
          isMonitoringDexRef.current = false;
          setIsMonitoring(false);
          setIsMonitoringDex(false);
          isHunterActiveRef.current = false;
          setIsHunterActive(false);
          isLastTradeHunterRef.current = false;
          dexHunterCountRef.current = 0;
          setDexHunterCount(0);
          pendingTradesRef.current = [];
          isAutoTradingRef.current = false;
          setIsAutoTrading(false);
          setAuthState(prev => ({
            ...prev,
            balance: newBalance,
            accounts: prev.accounts.map((acc, idx) =>
              idx === prev.activeAccountIndex ? { ...acc, balance: newBalance } : acc
            ),
          }));

          setTerminalMessage({
            type: 'sl',
            title: 'MAX MARTINGALE REACHED',
            description: `Reached ${dexMaxMartingaleCount} consecutive losses (Max Martingale limit). Bot execution has been stopped.`,
          });
          return;
        }

        const baseStakeDisplay = Math.max(0.35, parseFloat(settingsRef.current.stake || '0.35') || 0.35).toFixed(2);
        toast({
          title: 'Max Martingale Reset',
          description: `${dexMaxMartingaleCount} consecutive losses reached. Stake reset to $${baseStakeDisplay} and trading continues.`,
        });
      }

      if (isHunterEnabledRef.current) {
        if (anyWon) {
          // Win immediately pauses Hunter and returns to waiting for the next signal
          isHunterActiveRef.current = false;
          setIsHunterActive(false);
          isLastTradeHunterRef.current = false;
          lastHunterTradeRef.current = null;
          lastHunterMatchTargetsRef.current = [];
          dexHunterCountRef.current = 0;
          setDexHunterCount(0);
        } else {
          // Loss: count every strike in the sequence so total strikes never exceed hunterLimit
          if (pendingTrades.length > 0) {
            const firstTrade = pendingTrades[0];
            lastHunterTradeRef.current = {
              type: firstTrade.type,
              barrier: firstTrade.barrier,
            };
            if (firstTrade.type === 'match') {
              const matchTargets = pendingTrades
                .map((t) => t.barrier)
                .filter((b): b is number => typeof b === 'number' && !Number.isNaN(b));
              if (matchTargets.length > 0) {
                lastHunterMatchTargetsRef.current = matchTargets;
              }
            }
          }

          const nextHunterCount = dexHunterCountRef.current + 1;
          dexHunterCountRef.current = nextHunterCount;
          setDexHunterCount(nextHunterCount);

          const hunterLimit = Math.max(1, parseInt(settingsRef.current.hunterCount || '3', 10) || 3);
          if (settingsRef.current.isHunterCountEnabled && nextHunterCount >= hunterLimit) {
            // Stop ONLY Hunter striking and keep the robot active waiting for a new signal.
            // Martingale / Ratio Recovery state is preserved so the next signal continues from where it stopped.
            const settleTickKey = tick.id || tick.epoch;
            lastDexEpochRef.current = settleTickKey;
            lastAiTradeEpochRef.current = settleTickKey;
            lastDigitMatchEpochRef.current = settleTickKey;
            lastMagicBoxEpochRef.current = settleTickKey;

            isHunterActiveRef.current = false;
            setIsHunterActive(false);
            isLastTradeHunterRef.current = false;
            lastHunterTradeRef.current = null;
            lastHunterMatchTargetsRef.current = [];
            dexHunterCountRef.current = 0;
            setDexHunterCount(0);

            toast({
              title: 'Hunter Strike Limit Reached',
              description: `Reached ${nextHunterCount}/${hunterLimit} strike${hunterLimit === 1 ? '' : 's'}. Hunter paused and waiting for next signal to continue.`,
            });
          } else {
            isHunterActiveRef.current = true;
            setIsHunterActive(true);
          }
        }
      } else {
        isHunterActiveRef.current = false;
        setIsHunterActive(false);
        isLastTradeHunterRef.current = false;
      }

      if (Date.now() - lastWsBalanceAtRef.current > 1500) {
        setAuthState(prev => ({
          ...prev,
          balance: newBalance,
          accounts: prev.accounts.map((acc, idx) =>
            idx === prev.activeAccountIndex ? { ...acc, balance: newBalance } : acc
          ),
        }));
      }
    }

    const remainingPending = pendingTradesRef.current.filter((t) => !settledIds.has(t.id));
    pendingTradesRef.current = remainingPending;
    if (remainingPending.length === 0) {
      isAutoTradingRef.current = false;
      setIsAutoTrading(false);
    }
  }, [getContractYield]);

  const handleSelfSettlementRef = useRef(handleSelfSettlement);
  useEffect(() => {
    handleSelfSettlementRef.current = handleSelfSettlement;
  }, [handleSelfSettlement]);

  const processHistoricalData = useCallback((prices: number[]) => {
    if (prices.length === 0) return;
    setIsAnalyzingDex(true);
    const currentParams = strategyParamsRef.current;
    const activeSym = selectedSymbolRef.current;
    const mode = currentParams.dexAnalysisMode || 'even_odd';
    const parsedBarrier = parseInt(currentParams.dexBarrier ?? '4', 10);
    const barrier = Number.isNaN(parsedBarrier) ? 4 : Math.max(0, Math.min(8, parsedBarrier));
    const underBarrier = 9 - barrier;
    const minLen = parseInt(currentParams.dexPatternMinLen || '2', 10);
    const maxLen = Math.min(parseInt(currentParams.dexPatternMaxLen || '4', 10), 8);
    
    const digits = prices.map(p => getDigit(p, activeSym));
    const symbols = digits.map(d => {
      if (mode === 'even_odd') return d % 2 === 0 ? 'E' : 'O';
      return d > barrier ? 'H' : 'L';
    });

    const patternsMap: Record<string, { pos: number; neg: number; total: number }> = {};

    for (let len = minLen; len <= maxLen; len++) {
      for (let i = 0; i < symbols.length - len - 3; i++) {
        const seq = symbols.slice(i, i + len).join('');
        if (!patternsMap[seq]) patternsMap[seq] = { pos: 0, neg: 0, total: 0 };
        
        for (let next = 1; next <= 3; next++) {
          const nextIdx = i + len + next - 1;
          if (mode === 'even_odd') {
            const outcome = symbols[nextIdx];
            if (outcome === 'E') patternsMap[seq].pos++;
            else patternsMap[seq].neg++;
          } else {
            const nextDigit = digits[nextIdx];
            if (nextDigit > barrier) patternsMap[seq].pos++;
            if (nextDigit < underBarrier) patternsMap[seq].neg++;
          }
          patternsMap[seq].total++;
        }
      }
    }

    const discovered: DiscoveredPattern[] = Object.entries(patternsMap)
      .filter(([_, stats]) => stats.total >= 6)
      .map(([seq, stats]) => {
        const posProb = (stats.pos / stats.total) * 100;
        const negProb = (stats.neg / stats.total) * 100;
        
        const bestOutcome = mode === 'even_odd' 
          ? (posProb >= negProb ? 'EVEN' : 'ODD')
          : (posProb >= negProb ? `OVER ${barrier}` : `UNDER ${underBarrier}`);
          
        return {
          sequence: seq,
          occurrences: stats.total / 3,
          evenProb: mode === 'even_odd' ? posProb : 0,
          oddProb: mode === 'even_odd' ? negProb : 0,
          overProb: mode === 'over_under' ? posProb : 0,
          underProb: mode === 'over_under' ? negProb : 0,
          bestOutcome,
          confidence: Math.max(posProb, negProb)
        };
      })
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, 50);

    setHistoricalAnalysis({
      totalSamples: prices.length,
      discoveredPatterns: discovered,
      lastDiscoveryEpoch: Date.now()
    });
    setIsAnalyzingDex(false);
  }, [strategyParams.dexAnalysisMode, strategyParams.dexBarrier, strategyParams.dexPatternMinLen, strategyParams.dexPatternMaxLen, selectedSymbol]);

  const processHistoricalDataRef = useRef(processHistoricalData);
  useEffect(() => {
    processHistoricalDataRef.current = processHistoricalData;
  }, [processHistoricalData]);

  const connect = useCallback(async (accountId: string, options?: { silent?: boolean }) => {
    if (ws.current) {
      isIntentionalCloseRef.current = true;
      ws.current.onclose = null;
      ws.current.onerror = null;
      ws.current.close();
      ws.current = null;
    }
    if (pingIntervalRef.current) {
      clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = null;
    }
    if (connectTimeoutRef.current) {
      clearTimeout(connectTimeoutRef.current);
      connectTimeoutRef.current = null;
    }

    isIntentionalCloseRef.current = false;
    isConnectingWsRef.current = true;
    activeAccountIdRef.current = accountId;

    if (!options?.silent) {
      setIsAuthorizing(true);
    }

    try {
      const sessionToken = getSessionToken();
      const otpController = new AbortController();
      // Generous 25s timeout so even very low/slow networks can obtain a WebSocket OTP persistently
      const otpTimeout = setTimeout(() => otpController.abort(), 25000);
      let otpStatus = 0;
      let otpData: any;
      try {
        if (IS_STATIC_HOST) {
          if (!sessionToken) {
            otpStatus = 401;
            otpData = { error: 'Neural Session Expired' };
          } else {
            const directOtp = await directDerivWsOtp(accountId, sessionToken, otpController.signal);
            otpStatus = directOtp.status;
            otpData = directOtp;
          }
        } else {
          const otpRes = await fetch('/api/deriv/ws-otp', {
            method: 'POST',
            cache: 'no-store',
            signal: otpController.signal,
            headers: {
              'Content-Type': 'application/json',
              ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {})
            },
            body: JSON.stringify({ account_id: accountId })
          });
          otpStatus = otpRes.status;
          otpData = await otpRes.json();
        }
      } finally {
        clearTimeout(otpTimeout);
      }

      if (otpStatus === 401) {
        isConnectingWsRef.current = false;
        patRef.current = null;
        sessionStorage.removeItem('deriv_pat_session');
        sessionStorage.removeItem(RECOVERY_SNAPSHOT_KEY);
        localStorage.removeItem('deriv_auth');
        setAuthState({ isLoggedIn: false, isAdmin: false, accounts: [], activeAccountIndex: 0 });
        setIsConnected(false);
        setIsReconnecting(false);
        setNetworkStrength(0);
        setNetworkLatencyMs(null);
        setNetworkQuality('offline');
        setIsAuthorizing(false);
        toast({ variant: "destructive", title: "Session Expired", description: "Please authorize your Deriv token again." });
        return;
      }
      
      if (!otpData.ws_url) throw new Error(otpData.error || 'WS URL Request Failed');

      const socket = new WebSocket(otpData.ws_url);
      ws.current = socket;

      // Generous 25s handshake window so low/weak networks can complete connection without dropping
      connectTimeoutRef.current = setTimeout(() => {
        if (socket.readyState === WebSocket.CONNECTING) {
          console.warn('WebSocket handshake timed out after 25s on weak link.');
          socket.close();
        }
      }, 25000);

      socket.onopen = () => {
        if (connectTimeoutRef.current) {
          clearTimeout(connectTimeoutRef.current);
          connectTimeoutRef.current = null;
        }
        const wasPausedByGlitch = hadNetworkGlitchPauseRef.current;
        isConnectingWsRef.current = false;
        failedReconnectAttemptsRef.current = 0;
        disconnectedAtRef.current = null;
        hasCeasedCompletelyRef.current = false;

        // Clear epoch locks and any unconfirmed auto-trading lock so trading resumes immediately
        lastDexEpochRef.current = null;
        lastDigitMatchEpochRef.current = null;
        lastAiTradeEpochRef.current = null;
        lastMagicBoxEpochRef.current = null;
        if (pendingTradesRef.current.length === 0) {
          isAutoTradingRef.current = false;
          setIsAutoTrading(false);
        }

        setIsConnected(true);
        setIsReconnecting(false);
        setNetworkGlitchState(false);
        setRefreshCountdown(null);
        missedPongsRef.current = 0;
        pingSentAtRef.current = null;
        lastMessageAtRef.current = Date.now();
        setNetworkStrength((prev) => (prev > 0 ? prev : 85));
        setNetworkQuality((prev) => (prev === 'offline' ? 'excellent' : prev));

        if (wasPausedByGlitch && (isMonitoringRef.current || isMonitoringDexRef.current)) {
          hadNetworkGlitchPauseRef.current = false;
          toast({
            title: 'Network Restored',
            description: 'Connection restored. Resuming trading immediately.',
          });
        }

        const sendPing = () => {
          if (socket.readyState !== WebSocket.OPEN) return;

          const silenceMs = Date.now() - lastMessageAtRef.current;

          if (pingSentAtRef.current !== null) {
            const waitingMs = performance.now() - pingSentAtRef.current;
            if (waitingMs > 4000) {
              missedPongsRef.current += 1;
              const degraded = Math.max(12, Math.round(45 - Math.min(33, waitingMs / 500)));
              setNetworkStrength(degraded);
              setNetworkQuality(degraded >= 35 ? 'fair' : 'poor');

              // Only enter glitch pause when truly stalled (3+ missed pongs AND 15s+ complete silence)
              if (missedPongsRef.current >= 3 && silenceMs > 15000) {
                setNetworkGlitchState(true);
              }
            }

            // Keep socket persistently open on low/slow networks; only close when offline or genuinely dead (90s+ silence & 6+ missed pongs)
            if ((typeof navigator !== 'undefined' && navigator.onLine === false) || (silenceMs > 90000 && missedPongsRef.current >= 6)) {
              console.warn('WebSocket completely silent for >90s or offline; closing dead socket for recovery.');
              socket.close();
              return;
            }

            // Keep waiting up to 10s for slow pongs before sending another probe
            if (waitingMs < 10000) return;
          }

          pingSentAtRef.current = performance.now();
          try {
            socket.send(JSON.stringify({ ping: 1 }));
          } catch (sendErr) {
            console.warn('Ping send failed:', sendErr);
          }
        };

        sendPing();
        pingIntervalRef.current = setInterval(sendPing, 4000);

        const sym = selectedSymbolRef.current;
        socket.send(JSON.stringify({ balance: 1, subscribe: 1 }));
        socket.send(JSON.stringify({ ticks_history: sym, adjust_start_time: 1, count: 1000, end: 'latest', style: 'ticks', subscribe: 1 }));
        setTimeout(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ active_symbols: 'brief' }));
          }
        }, 400);
      };

      socket.onmessage = (msg) => {
        lastMessageAtRef.current = Date.now();
        let data: any;
        try {
          data = JSON.parse(msg.data);
        } catch (parseErr) {
          console.warn('Deriv WebSocket message parse error:', parseErr);
          return;
        }

        if (data.error) {
          const errReqId = Number(data.req_id ?? data.echo_req?.req_id);
          if (Number.isFinite(errReqId) && pendingWsBuysRef.current.has(errReqId)) {
            const pendingBuy = pendingWsBuysRef.current.get(errReqId)!;
            pendingWsBuysRef.current.delete(errReqId);
            clearTimeout(pendingBuy.timer);
            pendingBuy.reject({
              isDerivWsError: true,
              code: data.error?.code,
              message: data.error?.message || 'Trade rejected by broker',
              details: data.error,
            });
            return;
          }

          const errCode = data.error?.code;
          const errMsg = data.error?.message || 'Deriv stream fault';
          const isPingError = data.msg_type === 'ping' || Boolean(data.echo_req?.ping);
          const isProposalError = data.msg_type === 'proposal' || Boolean(data.echo_req?.proposal);

          if (isPingError) {
            pingSentAtRef.current = null;
          }

          if (isProposalError) {
            console.warn('Deriv proposal quote notice:', data.error);
            return;
          }

          if (errCode === 'RequestTimeout' || errCode === 'RateLimit' || errCode === 'AlreadySubscribed') {
            console.warn('Deriv WebSocket transient notice:', data.error);
            if (errCode === 'RequestTimeout') {
              updateNetworkMetricsFromLatency(1200, false);
              // Retry ticks_history once with lighter batch if initial 1000-tick request timed out
              const timedOutSym = data.echo_req?.ticks_history;
              const prevCount = Number(data.echo_req?.count || 1000);
              if (timedOutSym && prevCount > 300 && socket.readyState === WebSocket.OPEN) {
                setTimeout(() => {
                  if (socket.readyState === WebSocket.OPEN && timedOutSym === selectedSymbolRef.current) {
                    socket.send(JSON.stringify({
                      ticks_history: timedOutSym,
                      adjust_start_time: 1,
                      count: 300,
                      end: 'latest',
                      style: 'ticks',
                      subscribe: 1,
                    }));
                  }
                }, 1500);
              }
            }
            setIsAuthorizing(false);
            return;
          }

          console.warn('Deriv WebSocket API error:', data.error);
          toast({ variant: "destructive", title: "Stream Error", description: errMsg });
          setIsAuthorizing(false);
          return;
        }

        if (data.msg_type === 'proposal' && data.proposal) {
          const askPrice = Number(data.proposal.ask_price);
          const payout = Number(data.proposal.payout);
          const propSym = String(data.echo_req?.symbol || selectedSymbolRef.current);
          const propType = String(data.echo_req?.contract_type || '');
          const propBarrierRaw = data.echo_req?.barrier;
          const propBarrier = propBarrierRaw !== undefined && propBarrierRaw !== '' ? parseInt(String(propBarrierRaw), 10) : undefined;

          if (Number.isFinite(askPrice) && Number.isFinite(payout) && askPrice > 0 && payout > askPrice && propType) {
            const yieldRatio = Math.round(((payout - askPrice) / askPrice) * 10000) / 10000;
            upsertPayoutChecklistEntry({
              symbol: propSym,
              contractType: propType,
              barrier: Number.isNaN(propBarrier as number) ? undefined : propBarrier,
              stake: askPrice,
              settlementProfit: payout - askPrice,
              settlementPayout: payout,
              payoutRatio: yieldRatio,
              source: 'deriv_proposal',
            });
          }
          return;
        }

        if (data.msg_type === 'buy' && data.buy) {
          const buyReqId = Number(data.req_id ?? data.echo_req?.req_id);
          if (Number.isFinite(buyReqId) && pendingWsBuysRef.current.has(buyReqId)) {
            const pendingBuy = pendingWsBuysRef.current.get(buyReqId)!;
            pendingWsBuysRef.current.delete(buyReqId);
            clearTimeout(pendingBuy.timer);
            pendingBuy.resolve(data.buy);
          }
          return;
        }

        if (data.msg_type === 'proposal_open_contract' && data.proposal_open_contract) {
          const poc = data.proposal_open_contract;
          const cid = poc.contract_id !== undefined ? String(poc.contract_id) : '';
          if (!cid) return;

          const meta = pendingContractMetaRef.current[cid];
          const matchedHist = historyRef.current.find((t) => String(t.contract_id) === cid);
          const symbol = String(poc.underlying || meta?.symbol || matchedHist?.symbol || selectedSymbolRef.current);
          const contractType = String(poc.contract_type || meta?.contractType || matchedHist?.contract_type || '');
          const barrier = meta?.barrier ?? matchedHist?.barrier ?? (poc.barrier !== undefined ? parseInt(String(poc.barrier), 10) : undefined);

          if (typeof poc.pip_size === 'number' && Number.isFinite(poc.pip_size)) {
            recordMarketPrecision(symbol, poc.pip_size);
            if (marketPipSizesRef.current[symbol] !== poc.pip_size) {
              marketPipSizesRef.current = { ...marketPipSizesRef.current, [symbol]: poc.pip_size };
              setMarketPipSizes(marketPipSizesRef.current);
            }
          }

          const buyPrice = Number(poc.buy_price) > 0 ? Number(poc.buy_price) : (meta?.stake || matchedHist?.stake || 0);
          const payout = Number(poc.payout);
          const yieldKey = contractType ? getContractYieldKey(contractType, Number.isNaN(barrier as number) ? undefined : barrier) : '';
          const checklistKey = yieldKey ? `${symbol}_${yieldKey}` : '';
          const existingEntry = checklistKey ? payoutChecklistRef.current[checklistKey] : undefined;

          // Capture contractual payout immediately on the first 1-2 trades (no waiting for settlement)
          let capturedPayout = false;
          if (!isChecklistEntryFixed(existingEntry) && contractType && buyPrice > 0 && Number.isFinite(payout) && payout > buyPrice) {
            const contractRatio = calcPayoutRatioFromSettlement(buyPrice, undefined, payout);
            if (contractRatio) {
              capturedPayout = true;
              upsertPayoutChecklistEntry({
                symbol,
                contractType,
                barrier: Number.isNaN(barrier as number) ? undefined : barrier,
                stake: buyPrice,
                settlementProfit: Math.round((payout - buyPrice + Number.EPSILON) * 100) / 100,
                settlementPayout: payout,
                payoutRatio: contractRatio,
                source: 'deriv_contract',
                lastContractId: cid,
              });
            }
          }

          // Align boundary-crossing trades (when a tick arrived mid-HTTP-flight) to the exact live exit tick
          if (meta?.needsBoundaryAlignment) {
            const pendingTrade = pendingTradesRef.current.find((t) => t.id === meta.tradeId);
            if (!pendingTrade) {
              meta.needsBoundaryAlignment = false;
            } else if (poc.exit_tick !== undefined && poc.exit_tick !== null && Number.isFinite(Number(poc.exit_tick))) {
              meta.needsBoundaryAlignment = false;
              pendingTrade.waitingForEntryAlignment = false;
              const exitEpoch = Number(poc.exit_tick_time || poc.date_expiry || Math.floor(Date.now() / 1000));
              const exitTickObj: Tick = {
                quote: Number(poc.exit_tick),
                epoch: exitEpoch,
                id: `poc-${cid}`,
                pip_size: typeof poc.pip_size === 'number' ? poc.pip_size : marketPipSizesRef.current[symbol],
              };
              handleSelfSettlementRef.current(exitTickObj, [pendingTrade.id]);
            } else if (poc.entry_tick_time !== undefined && poc.entry_tick_time !== null && Number.isFinite(Number(poc.entry_tick_time))) {
              const entryEpoch = Number(poc.entry_tick_time);
              meta.needsBoundaryAlignment = false;
              pendingTrade.waitingForEntryAlignment = false;
              pendingTrade.minExitEpoch = entryEpoch;
              const chronologicalTicks = [...liveTicksRef.current].reverse();
              const matchedExitTick = chronologicalTicks.find((t) => t.epoch > entryEpoch);
              if (matchedExitTick) {
                handleSelfSettlementRef.current(matchedExitTick, [pendingTrade.id]);
              }
            }
          }

          const stillAligning = Boolean(meta?.needsBoundaryAlignment);
          const stillNeedsPayout = !capturedPayout && !isChecklistEntryFixed(existingEntry);
          if (!stillAligning && (!stillNeedsPayout || poc.is_sold)) {
            if (poc.id && socket.readyState === WebSocket.OPEN) {
              try {
                socket.send(JSON.stringify({ forget: poc.id }));
              } catch {}
            }
            delete pendingContractMetaRef.current[cid];
          }
          return;
        }

        if (data.msg_type === 'pong') {
          const rtt = pingSentAtRef.current !== null ? Math.max(1, Math.round(performance.now() - pingSentAtRef.current)) : null;
          pingSentAtRef.current = null;
          missedPongsRef.current = 0;
          if (rtt !== null) {
            updateNetworkMetricsFromLatency(rtt, false);
          } else {
            setNetworkGlitchState(false);
          }
        }
        
        if (data.msg_type === 'tick') {
          if (networkGlitchRef.current && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
            missedPongsRef.current = 0;
            setNetworkStrength((prev) => (prev < 60 ? 85 : prev));
            setNetworkQuality((prev) => (prev === 'offline' || prev === 'poor' || prev === 'fair' ? 'excellent' : prev));
            setNetworkGlitchState(false);
            if (hadNetworkGlitchPauseRef.current && (isMonitoringRef.current || isMonitoringDexRef.current)) {
              hadNetworkGlitchPauseRef.current = false;
              toast({
                title: 'Network Restored',
                description: 'Live ticks resumed. Continuing trading immediately.',
              });
            }
          } else if (missedPongsRef.current === 0) {
            setNetworkStrength((prev) => (prev === 0 ? 85 : prev));
            setNetworkQuality((prev) => (prev === 'offline' ? 'excellent' : prev));
          }
          if (data.tick?.symbol && typeof data.tick.pip_size === 'number' && Number.isFinite(data.tick.pip_size)) {
            recordMarketPrecision(data.tick.symbol, data.tick.pip_size);
            if (marketPipSizesRef.current[data.tick.symbol] !== data.tick.pip_size) {
              marketPipSizesRef.current = { ...marketPipSizesRef.current, [data.tick.symbol]: data.tick.pip_size };
              setMarketPipSizes(marketPipSizesRef.current);
            }
          }
          if (data.tick.symbol === selectedSymbolRef.current) {
            const incomingEpoch = Number(data.tick.epoch);
            if (
              lastTickEpochRef.current === incomingEpoch ||
              (lastTickEpochRef.current !== null && incomingEpoch < lastTickEpochRef.current)
            ) {
              return;
            }
            lastTickEpochRef.current = incomingEpoch;
            tickSequenceRef.current += 1;
            const resolvedPip =
              typeof data.tick.pip_size === 'number'
                ? data.tick.pip_size
                : marketPipSizesRef.current[data.tick.symbol];
            const newTick: Tick = {
              quote: data.tick.quote,
              epoch: incomingEpoch,
              id: `tick-${incomingEpoch}`,
              ...(typeof resolvedPip === 'number' ? { pip_size: resolvedPip } : {}),
              seq: tickSequenceRef.current,
            };

            const nextTicks = [newTick, ...liveTicksRef.current.filter((t) => t.epoch !== incomingEpoch)].slice(0, 10000);
            liveTicksRef.current = nextTicks;
            setCurrentTicks(nextTicks);

            if (
              pendingTradesRef.current.some(
                (t) => !t.waitingForEntryAlignment && (t.minExitEpoch === undefined || newTick.epoch > t.minExitEpoch)
              )
            ) {
              handleSelfSettlementRef.current(newTick);
            }
          }
        }
        
        if (data.msg_type === 'active_symbols') {
          if (data.active_symbols && Array.isArray(data.active_symbols)) {
            const filtered = data.active_symbols.filter((s: any) => s && s.symbol && typeof s.symbol === 'string' && s.symbol.startsWith('R_'));
            setMarkets(filtered.length > 0 ? filtered : FALLBACK_MARKETS);
          }
        }

        if (data.msg_type === 'history') {
          const histSym = data.echo_req?.ticks_history;
          if (histSym && histSym !== selectedSymbolRef.current) return;
          const prices = data.history.prices as number[];
          const times = data.history.times as number[];
          if (prices && prices.length > 0) {
            const symPip = marketPipSizesRef.current[selectedSymbolRef.current];
            const historicalTicks: Tick[] = prices
              .map((p, i) => ({
                quote: p,
                epoch: times ? times[i] : 0,
                id: `hist-${times ? times[i] : i}`,
                ...(typeof symPip === 'number' ? { pip_size: symPip } : {}),
              }))
              .sort((a, b) => b.epoch - a.epoch);
            const newestHistEpoch = historicalTicks[0]?.epoch ?? 0;
            const newerLiveTicks = liveTicksRef.current.filter((t) => t.epoch > newestHistEpoch);
            const mergedTicks = [...newerLiveTicks, ...historicalTicks].slice(0, 10000);
            liveTicksRef.current = mergedTicks;
            lastTickEpochRef.current = mergedTicks[0]?.epoch ?? null;
            setCurrentTicks(mergedTicks);
            processHistoricalDataRef.current(prices);
          }
        }

        if (data.msg_type === 'balance') {
          lastWsBalanceAtRef.current = Date.now();
          balanceRef.current = Number(data.balance.balance) || 0;
          setAuthState(prev => ({
            ...prev,
            balance: data.balance.balance,
            currency: data.balance.currency,
            accounts: prev.accounts.map((acc, idx) =>
              idx === prev.activeAccountIndex ? { ...acc, balance: data.balance.balance, currency: data.balance.currency } : acc
            ),
          }));
          setIsAuthorizing(false);
        }
      };

      const markDisconnected = () => {
        if (connectTimeoutRef.current) {
          clearTimeout(connectTimeoutRef.current);
          connectTimeoutRef.current = null;
        }
        if (pingIntervalRef.current) {
          clearInterval(pingIntervalRef.current);
          pingIntervalRef.current = null;
        }
        isConnectingWsRef.current = false;
        pingSentAtRef.current = null;
        if (isIntentionalCloseRef.current || isUnloadingRef.current) return;

        rejectAllPendingWsBuys('WebSocket disconnected during trade execution.');
        activeTradeControllersRef.current.forEach((ctrl) => ctrl.abort());
        activeTradeControllersRef.current.clear();
        if (pendingTradesRef.current.length === 0) {
          isAutoTradingRef.current = false;
          setIsAutoTrading(false);
        }

        failedReconnectAttemptsRef.current += 1;
        if (disconnectedAtRef.current === null) {
          disconnectedAtRef.current = Date.now();
        }
        if (
          (typeof navigator !== 'undefined' && navigator.onLine === false) ||
          failedReconnectAttemptsRef.current >= 5 ||
          Date.now() - disconnectedAtRef.current >= 45000
        ) {
          hasCeasedCompletelyRef.current = true;
        }

        writeRecoverySnapshot();
        setIsConnected(false);
        setNetworkStrength(0);
        setNetworkLatencyMs(null);
        setNetworkQuality('offline');
        setNetworkGlitchState(true);
        setIsReconnecting(true);
        setIsAuthorizing(false);
      };

      socket.onerror = (event) => {
        console.error('Deriv WebSocket error:', event);
        markDisconnected();
      };

      socket.onclose = () => {
        markDisconnected();
      };
    } catch (err: any) {
      isConnectingWsRef.current = false;
      failedReconnectAttemptsRef.current += 1;
      if (disconnectedAtRef.current === null) {
        disconnectedAtRef.current = Date.now();
      }
      if (
        (typeof navigator !== 'undefined' && navigator.onLine === false) ||
        failedReconnectAttemptsRef.current >= 5 ||
        Date.now() - disconnectedAtRef.current >= 45000
      ) {
        hasCeasedCompletelyRef.current = true;
      }

      activeTradeControllersRef.current.forEach((ctrl) => ctrl.abort());
      activeTradeControllersRef.current.clear();
      if (pendingTradesRef.current.length === 0) {
        isAutoTradingRef.current = false;
        setIsAutoTrading(false);
      }

      console.error('Deriv WebSocket connect error:', err);
      writeRecoverySnapshot();
      setIsConnected(false);
      setNetworkStrength(0);
      setNetworkLatencyMs(null);
      setNetworkQuality('offline');
      setNetworkGlitchState(true);
      setIsReconnecting(true);
      setIsAuthorizing(false);
      if (!options?.silent) {
        toast({ variant: "destructive", title: "WebSocket Disconnected", description: err.message || "Retrying persistent WebSocket connection..." });
      }
    }
  }, [getSessionToken, updateNetworkMetricsFromLatency, writeRecoverySnapshot, upsertPayoutChecklistEntry, isChecklistEntryFixed, setNetworkGlitchState, rejectAllPendingWsBuys]);

  useEffect(() => {
    lastTickEpochRef.current = null;
    liveTicksRef.current = [];
    aiSignalLatchRef.current = { over: false, under: false };
    setCurrentTicks([]);
    if (!ws.current || ws.current.readyState !== WebSocket.OPEN) return;
    ws.current.send(JSON.stringify({ forget_all: 'ticks' }));
    ws.current.send(JSON.stringify({ ticks_history: selectedSymbol, adjust_start_time: 1, count: 1000, end: 'latest', style: 'ticks', subscribe: 1 }));
  }, [selectedSymbol]);

  const fetchHistoricalData = (count: number) => {
    if (!ws.current || ws.current.readyState !== WebSocket.OPEN) return;
    ws.current.send(JSON.stringify({
      ticks_history: selectedSymbol,
      adjust_start_time: 1,
      count: Math.min(count, 10000),
      end: 'latest',
      style: 'ticks'
    }));
  };

  useEffect(() => {
    if (!isMonitoringDex || activeRobotId !== 'calculation_dex') return;
    const priceBuffer = currentTicks.slice(0, parseInt(strategyParams.dexTickCount || '1000')).map(t => t.quote).reverse();
    if (priceBuffer.length > 0) {
      processHistoricalData(priceBuffer);
    }
  }, [currentTicks.length > 0 ? currentTicks[0].epoch : null, isMonitoringDex, activeRobotId, strategyParams.dexTickCount, strategyParams.dexAnalysisMode, strategyParams.dexBarrier, strategyParams.dexPatternMinLen, strategyParams.dexPatternMaxLen, processHistoricalData]);

  const placeTrade = useCallback(async (params: { type: string; barrier?: number }) => {
    if (isSessionResettingRef.current) return null;
    const baseStake = parseFloat(executionSettings.stake);
    if (!Number.isFinite(baseStake) || baseStake <= 0) return null;
    let stake = baseStake;

    // Virtual execution logic for Calculation Dex & AI Trade Virtual Shifts
    const isVirtualShiftRobot =
      activeRobotIdRef.current === 'calculation_dex' ||
      activeRobotIdRef.current === 'ai_trade';
    const useVirtualShift =
      isVirtualShiftRobot &&
      settingsRef.current.isVirtualShiftsEnabled &&
      (isVirtualShifted || isVirtualShiftedRef.current);
    const useVirtual = useVirtualShift;

    const payoutRatio = getContractYield(params.type, params.barrier);
    const activeMtgLevel = currentMartingaleLevelRef.current;

    if (!useVirtual && settingsRef.current.isRatioRecoveryEnabled) {
      stake = getRatioRecoveryNextStake(ratioRecoveryStateRef.current, baseStake, payoutRatio);
    } else if (!useVirtual && activeMtgLevel > 0) {
      if (settingsRef.current.isAutoMartingaleEnabled) {
        stake = getAutoMartingaleNextStake(historyRef.current, activeMtgLevel, baseStake, payoutRatio);
      } else {
        stake = baseStake * Math.pow(parseFloat(executionSettings.martingale), activeMtgLevel);
      }
    }

    if (useVirtual) {
      const latestVirtualTick = liveTicksRef.current[0] || currentTicks[0];
      const cleanVirtualType = params.type.toUpperCase().replace(/^DIGIT/, '');
      const virtualItem: TradeHistoryItem = {
        id: `virtual-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
        symbol: selectedSymbol,
        type: params.type,
        contract_type: `DIGIT${cleanVirtualType}`,
        stake: baseStake,
        status: 'open',
        timestamp: Date.now(),
        entry_epoch: latestVirtualTick?.epoch || Date.now() / 1000,
        entry_tick: latestVirtualTick?.quote || 0,
        barrier: params.barrier,
        martingale_level: 0,
        is_virtual_trade: true,
        minExitEpoch: latestVirtualTick?.epoch,
      };
      historyRef.current = [virtualItem, ...historyRef.current];
      setHistory(prev => [virtualItem, ...prev]);
      return virtualItem;
    }

    const account = authState.accounts[authState.activeAccountIndex];
    if (!account || isUnloadingRef.current || !isConnectedRef.current) return null;

    const cleanType = params.type.toUpperCase().replace(/^DIGIT/, '');
    const contractType = `DIGIT${cleanType}`;
    const needsBarrier = ['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF'].includes(contractType);
    const hasBarrier = needsBarrier && params.barrier !== undefined && params.barrier !== null;
    const roundedStake = Math.round((stake + Number.EPSILON) * 100) / 100;
    const currency = authState.currency || account.currency || 'USD';

    // Lightly stagger parallel multi-target dispatches (e.g. Digit Match)
    const isWsOpenNow = Boolean(ws.current && ws.current.readyState === WebSocket.OPEN);
    const minDispatchGapMs = isWsOpenNow ? 45 : 110;
    const nowMs = Date.now();
    const scheduledAt = Math.max(nowMs, lastTradeDispatchAtRef.current + minDispatchGapMs);
    lastTradeDispatchAtRef.current = scheduledAt;
    const waitMs = scheduledAt - nowMs;
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      if (isUnloadingRef.current || !isConnectedRef.current || isSessionResettingRef.current) return null;
    }

    const preFetchSeq = tickSequenceRef.current;
    const preFetchTick = liveTicksRef.current[0] || currentTicks[0];
    const preFetchEpoch = preFetchTick?.epoch ?? lastTickEpochRef.current ?? null;

    const payload = JSON.stringify({
      account_id: account.account_id,
      is_virtual: account.is_virtual,
      contract_type: contractType,
      symbol: selectedSymbol,
      stake: roundedStake.toFixed(2),
      ...(hasBarrier ? { barrier: params.barrier } : {}),
      currency
    });

    const isTransientGatewayStatus = (status: number) =>
      status === 502 || status === 503 || status === 504;

    const showDedupedTradeToast = (description: string) => {
      const now = Date.now();
      if (
        lastTradeToastRef.current.msg === description &&
        now - lastTradeToastRef.current.at < 3500
      ) {
        return;
      }
      lastTradeToastRef.current = { msg: description, at: now };
      toast({ variant: "destructive", title: "Execution Fault", description });
    };

    const clearEpochLocks = () => {
      lastDexEpochRef.current = null;
      lastDigitMatchEpochRef.current = null;
      lastAiTradeEpochRef.current = null;
      lastMagicBoxEpochRef.current = null;
    };

    const sendWsBuyOnce = (symbolKey: 'symbol' | 'underlying_symbol') =>
      new Promise<any>((resolve, reject) => {
        const socket = ws.current;
        if (!socket || socket.readyState !== WebSocket.OPEN) {
          reject({ isDerivWsError: true, code: 'SocketNotOpen', message: 'WebSocket not open' });
          return;
        }
        const reqId = (wsReqSeqRef.current += 1);
        const timer = setTimeout(() => {
          if (pendingWsBuysRef.current.has(reqId)) {
            pendingWsBuysRef.current.delete(reqId);
            reject({ isDerivWsError: true, code: 'BuyTimeout', message: 'Broker confirmation timed out. Retrying next tick.' });
          }
        }, 12000);
        pendingWsBuysRef.current.set(reqId, { resolve, reject, timer });

        try {
          socket.send(JSON.stringify({
            buy: 1,
            price: roundedStake,
            parameters: {
              amount: roundedStake,
              basis: 'stake',
              contract_type: contractType,
              currency,
              duration: 1,
              duration_unit: 't',
              [symbolKey]: selectedSymbol,
              ...(hasBarrier ? { barrier: String(params.barrier) } : {}),
            },
            req_id: reqId,
          }));
        } catch (sendErr: any) {
          clearTimeout(timer);
          pendingWsBuysRef.current.delete(reqId);
          reject({ isDerivWsError: true, code: 'SocketNotOpen', message: sendErr?.message || 'WebSocket send failed' });
        }
      });

    const executeTradeFetch = async () => {
      const sessionToken = getSessionToken();
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 20000);
      activeTradeControllersRef.current.add(controller);

      try {
        if (IS_STATIC_HOST) {
          if (!sessionToken) {
            return new Response(JSON.stringify({ ok: false, error: 'Neural Session Expired' }), {
              status: 401,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          const directRes = await directDerivBulkPurchase(
            {
              account_id: account.account_id,
              is_virtual: account.is_virtual,
              contract_type: contractType,
              symbol: selectedSymbol,
              stake: roundedStake.toFixed(2),
              ...(hasBarrier ? { barrier: params.barrier } : {}),
              currency,
            },
            sessionToken,
            controller.signal
          );
          return new Response(JSON.stringify(directRes.body), {
            status: directRes.status,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return await fetch('/api/deriv/trade', {
          method: 'POST',
          credentials: 'same-origin',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {})
          },
          body: payload
        });
      } finally {
        clearTimeout(timeoutId);
        activeTradeControllersRef.current.delete(controller);
      }
    };

    try {
      let result: any = null;
      let res: Response | null = null;
      let parsedBody: any = null;
      let tradeSource: 'ws_buy' | 'rest' = 'rest';
      let shouldFallbackToRest = true;

      // Primary path: execute directly over the authenticated OTP WebSocket
      // (avoids HTTP bulk-purchase 502 gateway errors and reduces tick latency)
      if (ws.current && ws.current.readyState === WebSocket.OPEN) {
        let switchedSymbolKey = false;
        let retriedRateLimit = false;
        for (let wsAttempt = 0; wsAttempt < 3; wsAttempt++) {
          try {
            const buyData = await sendWsBuyOnce(wsBuySymbolKeyRef.current);
            if (!buyData || buyData.contract_id === undefined || buyData.contract_id === null) {
              throw { isDerivWsError: true, code: 'MissingContractId', message: 'Broker returned no contract confirmation.' };
            }
            const wsBuyPrice = Number(buyData.buy_price) > 0 ? Number(buyData.buy_price) : roundedStake;
            const wsPayout = Number(buyData.payout);
            const wsRatio =
              Number.isFinite(wsPayout) && wsPayout > wsBuyPrice
                ? Math.round(((wsPayout - wsBuyPrice) / wsBuyPrice) * 10000) / 10000
                : undefined;

            if (
              buyData.balance_after !== undefined &&
              buyData.balance_after !== null &&
              Number.isFinite(Number(buyData.balance_after))
            ) {
              balanceRef.current = Number(buyData.balance_after);
            }

            result = {
              ok: true,
              data: {
                contract_id: buyData.contract_id,
                transaction_id: buyData.transaction_id,
                buy_price: buyData.buy_price ?? wsBuyPrice,
                ...(Number.isFinite(wsPayout) && wsPayout > 0 ? { payout: wsPayout } : {}),
                ...(buyData.purchase_time !== undefined ? { purchase_time: buyData.purchase_time } : {}),
                ...(buyData.start_time !== undefined ? { start_time: buyData.start_time, date_start: buyData.start_time } : {}),
                ...(wsRatio !== undefined ? { checklist_payout_ratio: wsRatio } : {}),
              },
            };
            tradeSource = 'ws_buy';
            shouldFallbackToRest = false;
            break;
          } catch (wsErr: any) {
            const wsCode = String(wsErr?.code || '');
            const wsMsg = String(wsErr?.message || 'Trade rejected by broker');
            const lowerMsg = wsMsg.toLowerCase();
            const detailsText = wsErr?.details ? JSON.stringify(wsErr.details).toLowerCase() : '';

            // Retry once with the alternate symbol key name if the OTP WebSocket rejects `parameters` / symbol key
            const isValidationErr =
              wsCode === 'InputValidationFailed' ||
              wsCode === 'BadInputRequest' ||
              wsCode === 'ContractBuyValidationError';
            const mentionsSymbolOrParams =
              isValidationErr &&
              (lowerMsg.includes('underlying_symbol') ||
                lowerMsg.includes('symbol') ||
                lowerMsg.includes('parameters') ||
                detailsText.includes('underlying_symbol') ||
                detailsText.includes('symbol'));
            if (!switchedSymbolKey && mentionsSymbolOrParams) {
              switchedSymbolKey = true;
              wsBuySymbolKeyRef.current =
                wsBuySymbolKeyRef.current === 'underlying_symbol' ? 'symbol' : 'underlying_symbol';
              continue;
            }

            // Brief retry on rate-limit bursts (e.g., multi-target Digit Match)
            if (!retriedRateLimit && wsCode === 'RateLimit') {
              retriedRateLimit = true;
              await new Promise((resolve) => setTimeout(resolve, 350));
              if (isUnloadingRef.current || !isConnectedRef.current) return null;
              continue;
            }

            // Only fall back to REST if the WebSocket itself cannot handle `buy` or wasn't open before sending
            if (wsCode === 'UnrecognisedRequest' || wsCode === 'SocketNotOpen') {
              console.warn('Deriv WS buy unavailable, falling back to REST trade endpoint:', wsCode, wsMsg);
              shouldFallbackToRest = true;
              break;
            }

            // Do not double-buy via REST on mid-flight disconnect, timeout, or definite broker rejection
            shouldFallbackToRest = false;
            console.warn('Deriv WS buy rejected:', wsCode, wsMsg, wsErr?.details);
            if (wsCode === 'BuyTimeout' || wsCode === 'RateLimit' || wsCode === 'SocketClosed') {
              clearEpochLocks();
            }
            if (wsCode === 'SocketClosed') {
              return null;
            }
            const paramDetail =
              typeof wsErr?.details?.details?.parameters === 'string'
                ? wsErr.details.details.parameters
                : typeof wsErr?.details?.parameters === 'string'
                  ? wsErr.details.parameters
                  : '';
            const fullMsg = paramDetail ? `${wsMsg} (${paramDetail})` : wsMsg;
            if (wsCode === 'InvalidToken' || wsCode === 'AuthorizationRequired') {
              showDedupedTradeToast(`${fullMsg} Please reconnect your Deriv token.`);
            } else {
              showDedupedTradeToast(fullMsg);
            }
            return null;
          }
        }
      }

      if (!result && shouldFallbackToRest) {
        const parseTradeResponse = async (response: Response) => {
          const rawText = await response.text();
          if (!rawText || !rawText.trim()) {
            return { parsed: null as any, rawText: '' };
          }
          try {
            return { parsed: JSON.parse(rawText), rawText };
          } catch {
            return { parsed: null as any, rawText };
          }
        };

        let rawBodyText = '';
        let lastFetchErr: any = null;
        const retryDelaysMs = [500, 1000];

        for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
          try {
            res = await executeTradeFetch();
            lastFetchErr = null;
            if (res.status === 401) break;

            const parsedAttempt = await parseTradeResponse(res);
            parsedBody = parsedAttempt.parsed;
            rawBodyText = parsedAttempt.rawText;

            const shouldRetry =
              attempt < retryDelaysMs.length &&
              !isUnloadingRef.current &&
              (isTransientGatewayStatus(res.status) || !parsedBody);

            if (!shouldRetry) break;
            await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[attempt]));
            if (isUnloadingRef.current) return null;
          } catch (fetchErr: any) {
            if (isUnloadingRef.current || fetchErr?.name === 'AbortError') {
              return null;
            }
            lastFetchErr = fetchErr;
            if (attempt >= retryDelaysMs.length) {
              throw fetchErr;
            }
            await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[attempt]));
            if (isUnloadingRef.current) return null;
          }
        }

        if (!res) {
          if (lastFetchErr) throw lastFetchErr;
          return null;
        }

        if (res.status === 401) {
          patRef.current = null;
          sessionStorage.removeItem('deriv_pat_session');
          localStorage.removeItem('deriv_auth');
          setIsMonitoring(false);
          setIsMonitoringDex(false);
          setAuthState({ isLoggedIn: false, isAdmin: false, accounts: [], activeAccountIndex: 0 });
          setIsConnected(false);
          toast({ variant: "destructive", title: "Session Expired", description: "Please authorize your Deriv token again." });
          return null;
        }

        result = parsedBody || {
          ok: false,
          error: isTransientGatewayStatus(res.status)
            ? `Broker gateway temporarily unavailable (HTTP ${res.status}). Please retry.`
            : rawBodyText
              ? `Unexpected broker response (HTTP ${res.status})`
              : `Empty broker response (HTTP ${res.status}). Please retry.`,
        };
      }

      if (result && result.ok && result.data) {
        const cid = result.data.contract_id;
        const actualBuyPrice = Number(result.data.buy_price);
        const actualStake = Number.isFinite(actualBuyPrice) && actualBuyPrice > 0
          ? Math.round((actualBuyPrice + Number.EPSILON) * 100) / 100
          : Math.round((stake + Number.EPSILON) * 100) / 100;
        const contractType = `DIGIT${params.type.toUpperCase()}`;
        const tradeId = `trade-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
        const backendRatio = Number(result.data.checklist_payout_ratio);
        const txPayout = Number(result.data.payout);
        const yieldKey = getContractYieldKey(contractType, params.barrier);
        const checklistKey = `${selectedSymbol}_${yieldKey}`;
        const existingEntry = payoutChecklistRef.current[checklistKey];
        const alreadyFixed = isChecklistEntryFixed(existingEntry);

        const resolvedPayoutRatio = alreadyFixed && existingEntry
          ? existingEntry.payoutRatio
          : (Number.isFinite(backendRatio) && backendRatio > 0.01 ? backendRatio : payoutRatio);

        if (!alreadyFixed && Number.isFinite(backendRatio) && backendRatio > 0.01) {
          const roundedRatio = Math.round(backendRatio * 10000) / 10000;
          const expectedNet = Math.round(actualStake * roundedRatio * 100) / 100;
          const totalPayout = Number.isFinite(txPayout) && txPayout > actualStake ? txPayout : actualStake + expectedNet;
          upsertPayoutChecklistEntry({
            symbol: selectedSymbol,
            contractType,
            barrier: params.barrier,
            stake: actualStake,
            settlementProfit: expectedNet,
            settlementPayout: Math.round(totalPayout * 100) / 100,
            payoutRatio: roundedRatio,
            source: 'deriv_contract',
            lastContractId: cid,
            settlementSynced: true,
            skipBackendSync: tradeSource !== 'ws_buy',
          });
        }

        const updatedEntry = payoutChecklistRef.current[checklistKey];
        const isNowFixed = isChecklistEntryFixed(updatedEntry);
        const hasDirectBuyPayout = Number.isFinite(txPayout) && txPayout > actualStake;

        // Detect if 1+ live ticks arrived on the WebSocket while the trade HTTP request was in flight
        const ticksDuringFetch = liveTicksRef.current
          .filter((t) => (t.seq || 0) > preFetchSeq)
          .slice()
          .reverse();
        const rawPurchaseEpoch = Number(
          result.data.purchase_time ?? result.data.start_time ?? result.data.date_start
        );
        const hasPurchaseEpoch = Number.isFinite(rawPurchaseEpoch) && rawPurchaseEpoch > 0;
        const immediateExitFromPurchaseTime =
          ticksDuringFetch.length > 0 && hasPurchaseEpoch && ticksDuringFetch[0].epoch > rawPurchaseEpoch
            ? ticksDuringFetch[0]
            : null;
        const needsBoundaryAlignment =
          ticksDuringFetch.length > 0 &&
          !immediateExitFromPurchaseTime &&
          cid !== undefined &&
          cid !== null &&
          Boolean(ws.current && ws.current.readyState === WebSocket.OPEN);

        if (cid !== undefined && cid !== null && ((!isNowFixed && !hasDirectBuyPayout) || needsBoundaryAlignment)) {
          const cidStr = String(cid);
          pendingContractMetaRef.current[cidStr] = {
            tradeId,
            symbol: selectedSymbol,
            type: params.type,
            contractType,
            barrier: params.barrier,
            stake: actualStake,
            preTradeBalance: balanceRef.current || 0,
            placedAt: Date.now(),
            needsBoundaryAlignment,
            preFetchSeq,
          };

          // Inspect open contract only for initial payout capture (first 1-2 trades) or boundary-crossing tick alignment
          if (ws.current && ws.current.readyState === WebSocket.OPEN) {
            try {
              ws.current.send(JSON.stringify({
                proposal_open_contract: 1,
                contract_id: /^\d+$/.test(cidStr) ? Number(cidStr) : cidStr,
                subscribe: 1,
              }));
            } catch (pocErr) {
              console.warn('Deriv proposal_open_contract payout capture failed:', pocErr);
            }
          }
        }

        const newItem: TradeHistoryItem = {
          id: tradeId,
          symbol: selectedSymbol,
          type: params.type,
          contract_type: contractType,
          stake: actualStake,
          status: 'open',
          timestamp: Date.now(),
          entry_epoch: preFetchEpoch ?? Date.now() / 1000,
          entry_tick: preFetchTick?.quote || 0,
          barrier: params.barrier,
          martingale_level: activeMtgLevel,
          dynamic_payout: Number((actualStake * (1 + resolvedPayoutRatio)).toFixed(4)),
          contract_id: cid,
          payoutRatioUsed: resolvedPayoutRatio,
          ...(needsBoundaryAlignment
            ? { waitingForEntryAlignment: true }
            : !immediateExitFromPurchaseTime && preFetchEpoch !== null
              ? { minExitEpoch: preFetchEpoch }
              : {}),
        };
        historyRef.current = [newItem, ...historyRef.current];
        setHistory(prev => [newItem, ...prev]);

        if (immediateExitFromPurchaseTime) {
          pendingTradesRef.current = [...pendingTradesRef.current, newItem];
          handleSelfSettlementRef.current(immediateExitFromPurchaseTime, [newItem.id]);
          const settledItem = historyRef.current.find((t) => t.id === newItem.id) || {
            ...newItem,
            status: 'nil' as const,
          };
          return settledItem;
        }

        if (needsBoundaryAlignment) {
          pendingTradesRef.current = [...pendingTradesRef.current, newItem];
          setTimeout(() => {
            const stuck = pendingTradesRef.current.find(
              (t) => t.id === tradeId && t.waitingForEntryAlignment
            );
            if (!stuck) return;
            stuck.waitingForEntryAlignment = false;
            if (cid !== undefined && cid !== null && pendingContractMetaRef.current[String(cid)]) {
              pendingContractMetaRef.current[String(cid)].needsBoundaryAlignment = false;
            }
            const fallbackTick =
              liveTicksRef.current.filter((t) => (t.seq || 0) > preFetchSeq).slice().reverse()[0] ||
              liveTicksRef.current[0];
            if (fallbackTick && (stuck.minExitEpoch === undefined || fallbackTick.epoch > stuck.minExitEpoch)) {
              handleSelfSettlementRef.current(fallbackTick, [stuck.id]);
            }
          }, 2500);
        }

        return newItem;
      } else {
        const description = result?.error || 'Execution Denied';
        const statusCode = res?.status ?? 0;
        console.warn('Deriv placeTrade rejected:', statusCode, description, result?.source || '');
        if (isTransientGatewayStatus(statusCode) || !parsedBody) {
          clearEpochLocks();
        }
        showDedupedTradeToast(description);
        return null;
      }
    } catch (err: any) {
      if (isUnloadingRef.current || err?.name === 'AbortError') {
        return null;
      }
      console.warn('Deriv placeTrade error:', err?.message || err);
      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      const isSocketBroken = !ws.current || ws.current.readyState !== WebSocket.OPEN;
      if (isOffline || (err?.message === 'Failed to fetch' && isSocketBroken)) {
        setNetworkGlitchState(true);
        setIsConnected(false);
        setIsReconnecting(true);
        lastDexEpochRef.current = null;
        lastDigitMatchEpochRef.current = null;
        lastAiTradeEpochRef.current = null;
        lastMagicBoxEpochRef.current = null;
        return null;
      }
      if (err?.message === 'Failed to fetch') {
        // Keep the open WebSocket alive on low/slow networks and retry cleanly on the next tick
        lastDexEpochRef.current = null;
        lastDigitMatchEpochRef.current = null;
        lastAiTradeEpochRef.current = null;
        lastMagicBoxEpochRef.current = null;
        return null;
      }
      const description = err?.message || 'Trade execution failed';
      showDedupedTradeToast(description);
      return null;
    }
  }, [executionSettings.stake, executionSettings.martingale, executionSettings.isAutoMartingaleEnabled, currentMartingaleLevel, authState.accounts, authState.activeAccountIndex, authState.currency, selectedSymbol, currentTicks, isVirtualShifted, getSessionToken, getContractYield, isChecklistEntryFixed, upsertPayoutChecklistEntry, setNetworkGlitchState]);

  useEffect(() => {
    if (!isMonitoringDex) {
      lastDexEpochRef.current = null;
      return;
    }
    if (!isConnected || networkGlitch || networkGlitchRef.current || !historicalAnalysis || historicalAnalysis.discoveredPatterns.length === 0 || isAutoTrading || isAutoTradingRef.current || pendingTradesRef.current.length > 0) return;

    const latestTick = currentTicks[0];
    if (!latestTick) return;
    const tickKey = latestTick.id || latestTick.epoch;
    if (lastDexEpochRef.current === tickKey) return;

    const mode = strategyParams.dexAnalysisMode;
    const parsedBarrier = parseInt(strategyParams.dexBarrier ?? '4', 10);
    const barrier = Number.isNaN(parsedBarrier) ? 4 : Math.max(0, Math.min(8, parsedBarrier));

    const resolvePatternTrade = (pattern: DiscoveredPattern): { type: string; barrier?: number } => {
      const outcome = pattern.bestOutcome;
      if (outcome === 'EVEN') return { type: 'even' };
      if (outcome === 'ODD') return { type: 'odd' };
      if (outcome.includes('OVER')) {
        return { type: 'over', barrier: parseInt(outcome.split(' ')[1], 10) };
      }
      if (outcome.includes('UNDER')) {
        return { type: 'under', barrier: parseInt(outcome.split(' ')[1], 10) };
      }
      return { type: 'even' };
    };

    const hunterLimit = Math.max(1, parseInt(settingsRef.current.hunterCount || '3', 10) || 3);
    if (
      isHunterEnabled &&
      isHunterActiveRef.current &&
      settingsRef.current.isHunterCountEnabled &&
      dexHunterCountRef.current >= hunterLimit
    ) {
      isHunterActiveRef.current = false;
      setIsHunterActive(false);
      isLastTradeHunterRef.current = false;
      lastHunterTradeRef.current = null;
      lastHunterMatchTargetsRef.current = [];
      dexHunterCountRef.current = 0;
      setDexHunterCount(0);
      lastDexEpochRef.current = tickKey;
      return;
    }

    const hunterKickstarted = isHunterEnabled && isHunterActiveRef.current;
    let tradeToExecute: { type: string; barrier?: number } | null = null;

    if (hunterKickstarted) {
      tradeToExecute = lastHunterTradeRef.current || resolvePatternTrade(historicalAnalysis.discoveredPatterns[0]);
    } else {
      const primaryPattern = historicalAnalysis.discoveredPatterns[0];
      if (primaryPattern) {
        const len = primaryPattern.sequence.length;
        if (len > 0 && currentTicks.length >= len) {
          const samples = currentTicks.slice(0, len).reverse();
          const currentSeq = samples.map(t => {
            const d = getDigit(t.quote, selectedSymbol);
            if (mode === 'even_odd') return d % 2 === 0 ? 'E' : 'O';
            return d > barrier ? 'H' : 'L';
          }).join('');

          if (currentSeq === primaryPattern.sequence) {
            tradeToExecute = resolvePatternTrade(primaryPattern);
          }
        }
      }
    }

    if (tradeToExecute) {
      lastHunterTradeRef.current = tradeToExecute;
      isLastTradeHunterRef.current = hunterKickstarted;
      lastDexEpochRef.current = tickKey;
      isAutoTradingRef.current = true;
      setIsAutoTrading(true);
      placeTrade(tradeToExecute).then(t => {
        if (t && t.status === 'open') {
          if (!pendingTradesRef.current.some((p) => p.id === t.id)) {
            pendingTradesRef.current = [...pendingTradesRef.current, t];
          }
        } else {
          if (pendingTradesRef.current.length === 0) {
            isAutoTradingRef.current = false;
            setIsAutoTrading(false);
          }
        }
      }).catch(err => {
        console.error('Calculation Dex auto-trade error:', err);
        isAutoTradingRef.current = false;
        setIsAutoTrading(false);
      });
    }
  }, [currentTicks, isConnected, networkGlitch, isMonitoringDex, isHunterEnabled, isHunterActive, historicalAnalysis, isAutoTrading, strategyParams.dexAnalysisMode, strategyParams.dexBarrier, selectedSymbol, placeTrade]);

  const login = async (pat: string, mode: 'pat' | 'api', remember: boolean = false) => {
    setIsAuthorizing(true);
    try {
      const data = IS_STATIC_HOST
        ? await directDerivLogin(pat)
        : await (
            await fetch('/api/deriv/login', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ token: pat })
            })
          ).json();
      if (data.ok && data.accounts.length > 0) {
        patRef.current = pat;
        sessionStorage.setItem('deriv_pat_session', pat);

        let targetIndex = 0;
        if (sessionProtocol.isSaveSettingsEnabled) {
          try {
            const rawPrefs = localStorage.getItem(SAVED_PREFERENCES_KEY);
            if (rawPrefs) {
              const prefs = JSON.parse(rawPrefs);
              if (prefs.activeAccountId) {
                const matchedIdx = data.accounts.findIndex((a: any) => a.account_id === prefs.activeAccountId);
                if (matchedIdx >= 0) targetIndex = matchedIdx;
              } else if (typeof prefs.isVirtual === 'boolean') {
                const matchedIdx = data.accounts.findIndex((a: any) => Boolean(a.is_virtual) === prefs.isVirtual);
                if (matchedIdx >= 0) targetIndex = matchedIdx;
              }
            }
          } catch (prefErr) {
            console.error('Failed to read saved account preference on login:', prefErr);
          }
        }

        const primaryAccount = data.accounts[targetIndex] || data.accounts[0];
        const resolvedIndex = data.accounts.indexOf(primaryAccount);
        const newAuthState = {
          ...authState,
          isLoggedIn: true,
          accounts: data.accounts,
          activeAccountIndex: resolvedIndex >= 0 ? resolvedIndex : 0,
          isVirtual: primaryAccount.is_virtual,
          balance: primaryAccount.balance,
          currency: primaryAccount.currency,
          email: primaryAccount.email,
          mode
        };
        setAuthState(newAuthState);
        localStorage.setItem('deriv_auth', JSON.stringify(newAuthState));

        if (remember) {
          const existing = savedTokens.find(t => t.token === pat);
          if (!existing) {
            setSavedTokens(prev => {
              const next = [...prev, { label: data.accounts[0].email || pat.slice(0, 8), token: pat, mode }];
              localStorage.setItem('deriv_saved_tokens', JSON.stringify(next));
              return next;
            });
          }
        }

        connect(primaryAccount.account_id);
      } else {
        throw new Error(data.error || 'Identity Sync Failed');
      }
    } catch (err: any) {
      console.error('Deriv login error:', err);
      toast({ variant: "destructive", title: "Login Fault", description: err.message });
      setIsAuthorizing(false);
    }
  };

  const logout = useCallback(() => {
    isUnloadingRef.current = true;
    isIntentionalCloseRef.current = true;
    sessionStorage.removeItem(RECOVERY_SNAPSHOT_KEY);
    rejectAllPendingWsBuys('Session logged out.');
    activeTradeControllersRef.current.forEach((ctrl) => ctrl.abort());
    activeTradeControllersRef.current.clear();
    patRef.current = null;
    sessionStorage.removeItem('deriv_pat_session');
    if (IS_STATIC_HOST) {
      localStorage.clear();
      window.location.reload();
      return;
    }
    fetch('/api/deriv/login', { method: 'DELETE' }).catch((err) => {
      console.error('Deriv logout request failed:', err);
    }).finally(() => {
      localStorage.clear();
      window.location.reload();
    });
  }, [rejectAllPendingWsBuys]);

  const magicSignal = useMemo(() => {
    const result = analyzeMagicBox({
      ticks: currentTicks,
      symbol: selectedSymbol,
      strategyType,
      tickSample: executionSettings.tickSample,
      overBarrier: strategyParams.overBarrier,
      underBarrier: strategyParams.underBarrier,
      minAccuracy: strategyParams.magicMinAccuracy,
      includeBacktest: false,
    });
    if (!result?.signal) return null;
    return {
      type: result.signal.type,
      text: result.signal.text,
      confidence: result.signal.confidence,
      barrier: result.signal.barrier,
    };
  }, [
    currentTicks,
    strategyType,
    strategyParams.overBarrier,
    strategyParams.underBarrier,
    strategyParams.magicMinAccuracy,
    executionSettings.tickSample,
    selectedSymbol,
  ]);

  const matchedDigits = useMemo(() => {
    const rawSample = parseInt(String(executionSettings.tickSample || '').trim(), 10);
    const samplesCount = Number.isFinite(rawSample) && rawSample >= 1 ? rawSample : 30;
    if (currentTicks.length < samplesCount) return [];
    const stream = currentTicks.slice(0, samplesCount);
    const counts: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0 };
    const defaultPip = marketPipSizes[selectedSymbol];
    stream.forEach((tick) => {
      const d = getDigit(tick.quote, selectedSymbol, tick.pip_size ?? defaultPip);
      if (!Number.isNaN(d) && d >= 0 && d <= 9) counts[d]++;
    });
    return [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter((d) => counts[d] === 0);
  }, [currentTicks, selectedSymbol, marketPipSizes, executionSettings.tickSample]);

  const aiGaps = useMemo(() => {
    const rawSample = parseInt(String(executionSettings.tickSample || '').trim(), 10);
    const samplesCount = Number.isFinite(rawSample) && rawSample >= 1 ? rawSample : 20;
    if (currentTicks.length < samplesCount) {
      return { over: [] as number[], under: [] as number[], allMissing: [] as number[], samplesCount };
    }
    const stream = currentTicks.slice(0, samplesCount);
    const counts: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0 };
    const defaultPip = marketPipSizes[selectedSymbol];
    stream.forEach((tick) => {
      const d = getDigit(tick.quote, selectedSymbol, tick.pip_size ?? defaultPip);
      if (!Number.isNaN(d) && d >= 0 && d <= 9) counts[d]++;
    });

    const allMissing = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter((d) => counts[d] === 0);

    if (strategyParams.aiScannerMode === 'even_odd') {
      return {
        over: [0, 2, 4, 6, 8].filter((d) => counts[d] === 0),
        under: [1, 3, 5, 7, 9].filter((d) => counts[d] === 0),
        allMissing,
        samplesCount,
      };
    }

    const parsedOver = parseInt(strategyParams.overBarrier ?? '4', 10);
    const overB = Number.isFinite(parsedOver) ? Math.max(0, Math.min(8, parsedOver)) : 4;
    const parsedUnder = parseInt(strategyParams.underBarrier ?? '5', 10);
    const underB = Number.isFinite(parsedUnder) ? Math.max(1, Math.min(9, parsedUnder)) : 5;
    return {
      over: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter((d) => d > overB && counts[d] === 0),
      under: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter((d) => d < underB && counts[d] === 0),
      allMissing,
      samplesCount,
    };
  }, [currentTicks, selectedSymbol, marketPipSizes, executionSettings.tickSample, strategyParams.aiScannerMode, strategyParams.overBarrier, strategyParams.underBarrier]);

  useEffect(() => {
    let isMounted = true;

    const initSession = async () => {
      try {
        const savedAuth = localStorage.getItem('deriv_auth');
        const savedProtocol = localStorage.getItem('deriv_protocol');
        const tokens = localStorage.getItem('deriv_saved_tokens');

        if (tokens) setSavedTokens(JSON.parse(tokens));
        if (savedProtocol) {
          const parsedProto = { ...DEFAULT_SESSION_PROTOCOL, ...JSON.parse(savedProtocol) };
          setSessionProtocol(parsedProto);
          sessionProtocolRef.current = parsedProto;
        }

        // Always restore Total PnL & session count unless explicitly reset by the user
        let cooldownRestoredState: TotalPnlState | null = null;
        try {
          const rawTotalPnl = localStorage.getItem(TOTAL_PNL_STORAGE_KEY);
          if (rawTotalPnl) {
            const parsedPnl = JSON.parse(rawTotalPnl);
            if (parsedPnl && typeof parsedPnl === 'object') {
              const rawEndsAt =
                typeof parsedPnl.resetEndsAt === 'number' && Number.isFinite(parsedPnl.resetEndsAt)
                  ? parsedPnl.resetEndsAt
                  : null;
              const restoredPnl: TotalPnlState = {
                isEnabled: typeof parsedPnl.isEnabled === 'boolean' ? parsedPnl.isEnabled : false,
                totalPnl: Number.isFinite(Number(parsedPnl.totalPnl)) ? Number(parsedPnl.totalPnl) : 0,
                sessionCount: Math.max(0, Math.floor(Number(parsedPnl.sessionCount) || 0)),
                tpHits: Math.max(0, Math.floor(Number(parsedPnl.tpHits) || 0)),
                slHits: Math.max(0, Math.floor(Number(parsedPnl.slHits) || 0)),
                maxConsecutive: Math.max(0, Math.floor(Number(parsedPnl.maxConsecutive) || 0)),
                targetAmount: typeof parsedPnl.targetAmount === 'string' ? parsedPnl.targetAmount : '',
                resetDurationMinutes:
                  typeof parsedPnl.resetDurationMinutes === 'string' && parsedPnl.resetDurationMinutes
                    ? parsedPnl.resetDurationMinutes
                    : '5',
                resetEndsAt: rawEndsAt,
                resumeMonitoring: Boolean(parsedPnl.resumeMonitoring),
                resumeMonitoringDex: Boolean(parsedPnl.resumeMonitoringDex),
              };
              cooldownRestoredState = restoredPnl;
              totalPnlStateRef.current = restoredPnl;
              setTotalPnlState(restoredPnl);
            }
          }
        } catch (pnlErr) {
          console.error('Failed to restore Total PnL state:', pnlErr);
        }

        // Always restore saved Deriv payout checklist so confirmed contract payouts persist across sessions
        try {
          const rawChecklist = localStorage.getItem(PAYOUT_CHECKLIST_STORAGE_KEY);
          if (rawChecklist) {
            const parsedChecklist = JSON.parse(rawChecklist);
            if (parsedChecklist && typeof parsedChecklist === 'object') {
              const restoredChecklist: Record<string, PayoutChecklistEntry> = {};
              const seededYields: Record<string, number> = { ...contractYieldsRef.current };
              Object.entries(parsedChecklist).forEach(([k, entry]: [string, any]) => {
                if (entry && Number.isFinite(Number(entry.payoutRatio)) && Number(entry.payoutRatio) > 0.01) {
                  restoredChecklist[k] = entry as PayoutChecklistEntry;
                  seededYields[k] = Number(entry.payoutRatio);
                }
              });
              payoutChecklistRef.current = restoredChecklist;
              setPayoutChecklist(restoredChecklist);
              contractYieldsRef.current = seededYields;
              setContractYields(seededYields);
            }
          }
        } catch (checklistErr) {
          console.error('Failed to restore payout checklist:', checklistErr);
        }

        const proto = savedProtocol ? JSON.parse(savedProtocol) : DEFAULT_SESSION_PROTOCOL;
        let savedPrefs: any = null;
        if (proto.isSaveSettingsEnabled) {
          const savedStrategy = localStorage.getItem('deriv_strategy');
          const savedExec = localStorage.getItem('deriv_execution');
          const rawPrefs = localStorage.getItem(SAVED_PREFERENCES_KEY);

          if (rawPrefs) {
            savedPrefs = JSON.parse(rawPrefs);
            if (savedPrefs.selectedSymbol) {
              setSelectedSymbol(savedPrefs.selectedSymbol);
              selectedSymbolRef.current = savedPrefs.selectedSymbol;
            }
            if (savedPrefs.activeRobotId) setActiveRobotId(savedPrefs.activeRobotId);
            if (savedPrefs.strategyType) setStrategyType(savedPrefs.strategyType);
            if (typeof savedPrefs.isBotEnabled === 'boolean') setIsBotEnabled(savedPrefs.isBotEnabled);
            if (typeof savedPrefs.isHunterEnabled === 'boolean') setIsHunterEnabled(savedPrefs.isHunterEnabled);
            if (savedPrefs.strategyParams) setStrategyParams({ ...DEFAULT_STRATEGY_PARAMS, ...savedPrefs.strategyParams });
            if (savedPrefs.executionSettings) setExecutionSettings({ ...DEFAULT_EXECUTION_SETTINGS, ...savedPrefs.executionSettings });
          }

          if (savedStrategy && !savedPrefs?.strategyParams) setStrategyParams({ ...DEFAULT_STRATEGY_PARAMS, ...JSON.parse(savedStrategy) });
          if (savedExec && !savedPrefs?.executionSettings) setExecutionSettings({ ...DEFAULT_EXECUTION_SETTINGS, ...JSON.parse(savedExec) });
        }

        // Always restore persisted Trade History unless user clicked Clear Trade History
        let restoredHistory: TradeHistoryItem[] = [];
        try {
          const rawHistory = localStorage.getItem(TRADE_HISTORY_STORAGE_KEY);
          if (rawHistory) {
            const parsedHist = JSON.parse(rawHistory);
            if (Array.isArray(parsedHist)) {
              restoredHistory = parsedHist.map((t: TradeHistoryItem) =>
                t && t.status === 'open' ? { ...t, status: 'nil' as const } : t
              );
            }
          }
        } catch (histErr) {
          console.error('Failed to restore trade history:', histErr);
        }

        const rawRecovery = sessionStorage.getItem(RECOVERY_SNAPSHOT_KEY);
        let recoverySnapshot: any = null;
        if (rawRecovery) {
          try {
            const parsedRecovery = JSON.parse(rawRecovery);
            if (parsedRecovery && Date.now() - (parsedRecovery.savedAt || 0) < 30 * 60 * 1000) {
              recoverySnapshot = parsedRecovery;
            }
          } catch (recErr) {
            console.error('Failed to parse recovery snapshot:', recErr);
          }
          sessionStorage.removeItem(RECOVERY_SNAPSHOT_KEY);
        }

        // Also check continuous live trading snapshot so Start Trading never turns off on any refresh
        let liveTradingSnapshot: any = null;
        try {
          const rawLive = localStorage.getItem(LIVE_TRADING_STATE_KEY);
          if (rawLive) {
            const parsedLive = JSON.parse(rawLive);
            if (parsedLive && (parsedLive.isMonitoring || parsedLive.isMonitoringDex)) {
              liveTradingSnapshot = parsedLive;
            }
          }
        } catch (liveErr) {
          console.error('Failed to parse live trading state:', liveErr);
        }

        const activeSnapshot = recoverySnapshot || liveTradingSnapshot;

        if (restoredHistory.length > 0) {
          setHistory(restoredHistory);
          historyRef.current = restoredHistory;
        } else if (Array.isArray(recoverySnapshot?.history) && recoverySnapshot.history.length > 0) {
          const normalized = recoverySnapshot.history.map((t: TradeHistoryItem) =>
            t && t.status === 'open' ? { ...t, status: 'nil' as const } : t
          );
          setHistory(normalized);
          historyRef.current = normalized;
        }

        if (activeSnapshot) {
          if (activeSnapshot.selectedSymbol) {
            setSelectedSymbol(activeSnapshot.selectedSymbol);
            selectedSymbolRef.current = activeSnapshot.selectedSymbol;
          }
          if (activeSnapshot.activeRobotId) {
            setActiveRobotId(activeSnapshot.activeRobotId);
            activeRobotIdRef.current = activeSnapshot.activeRobotId;
          }
          if (activeSnapshot.strategyType) {
            setStrategyType(activeSnapshot.strategyType);
            strategyTypeRef.current = activeSnapshot.strategyType;
          }
          if (activeSnapshot.strategyParams) {
            const mergedParams = { ...DEFAULT_STRATEGY_PARAMS, ...activeSnapshot.strategyParams };
            setStrategyParams(mergedParams);
            strategyParamsRef.current = mergedParams;
          }
          if (activeSnapshot.executionSettings) {
            const mergedExec = { ...DEFAULT_EXECUTION_SETTINGS, ...activeSnapshot.executionSettings };
            setExecutionSettings(mergedExec);
            settingsRef.current = mergedExec;
          }
          if (typeof activeSnapshot.isBotEnabled === 'boolean') setIsBotEnabled(activeSnapshot.isBotEnabled);
          if (typeof activeSnapshot.isHunterEnabled === 'boolean') setIsHunterEnabled(activeSnapshot.isHunterEnabled);
          if (typeof activeSnapshot.currentMartingaleLevel === 'number') {
            setCurrentMartingaleLevel(activeSnapshot.currentMartingaleLevel);
            currentMartingaleLevelRef.current = activeSnapshot.currentMartingaleLevel;
          }
          if (typeof activeSnapshot.consecutiveRealLosses === 'number') {
            setConsecutiveRealLosses(activeSnapshot.consecutiveRealLosses);
            consecutiveRealLossesRef.current = activeSnapshot.consecutiveRealLosses;
          }
          if (typeof activeSnapshot.isVirtualShifted === 'boolean') {
            setIsVirtualShifted(activeSnapshot.isVirtualShifted);
            isVirtualShiftedRef.current = activeSnapshot.isVirtualShifted;
          }
          const isCooldownActive = Boolean(
            cooldownRestoredState?.resetEndsAt && Date.now() < cooldownRestoredState.resetEndsAt
          );
          if (!isCooldownActive) {
            if (typeof activeSnapshot.isMonitoring === 'boolean') {
              setIsMonitoring(activeSnapshot.isMonitoring);
              isMonitoringRef.current = activeSnapshot.isMonitoring;
            }
            if (typeof activeSnapshot.isMonitoringDex === 'boolean') {
              setIsMonitoringDex(activeSnapshot.isMonitoringDex);
              isMonitoringDexRef.current = activeSnapshot.isMonitoringDex;
            }
            if (typeof activeSnapshot.isHunterActive === 'boolean') {
              setIsHunterActive(activeSnapshot.isHunterActive);
              isHunterActiveRef.current = activeSnapshot.isHunterActive;
            }
            if (typeof activeSnapshot.dexHunterCount === 'number') {
              setDexHunterCount(activeSnapshot.dexHunterCount);
              dexHunterCountRef.current = activeSnapshot.dexHunterCount;
            }
            if (activeSnapshot.lastHunterTrade) {
              lastHunterTradeRef.current = activeSnapshot.lastHunterTrade;
            }
            if (Array.isArray(activeSnapshot.lastHunterMatchTargets)) {
              lastHunterMatchTargetsRef.current = activeSnapshot.lastHunterMatchTargets;
            }
          }
        }

        // Restore Ratio Recovery state if active
        try {
          const rawRatio = localStorage.getItem(RATIO_RECOVERY_STATE_KEY);
          const parsedRatio = activeSnapshot?.ratioRecoveryState || (rawRatio ? JSON.parse(rawRatio) : null);
          if (parsedRatio && typeof parsedRatio === 'object' && typeof parsedRatio.mode === 'number') {
            const normalizedRatio: RatioRecoveryState = {
              mode: Number(parsedRatio.mode) || 0,
              consecutiveLossesInMode: Number(parsedRatio.consecutiveLossesInMode) || 0,
              defaultStageLoss: Number(parsedRatio.defaultStageLoss) || 0,
              modePoolTarget: Number(parsedRatio.modePoolTarget) || 0,
              stepTargetProfit: Number(parsedRatio.stepTargetProfit) || 0,
              modeLossesAccumulator: Number(parsedRatio.modeLossesAccumulator) || 0,
              subLossPool: Number(parsedRatio.subLossPool) || 0,
              awaitingBaseWin: Boolean(parsedRatio.awaitingBaseWin),
            };
            ratioRecoveryStateRef.current = normalizedRatio;
            setRatioRecoveryState(normalizedRatio);
          }
        } catch (ratioErr) {
          console.error('Failed to restore ratio recovery state:', ratioErr);
        }

        // Always restore persisted Trade Timer unless user clicked Clear Trade History
        try {
          const rawTimer = localStorage.getItem(TRADE_TIMER_STORAGE_KEY);
          const parsedTimer = rawTimer ? JSON.parse(rawTimer) : activeSnapshot?.tradeTimer;
          const restoredIsTrading = Boolean(activeSnapshot?.isMonitoring || activeSnapshot?.isMonitoringDex);

          let restoredAccumulated = 0;
          let restoredStartedAt: number | null = null;

          if (parsedTimer && typeof parsedTimer === 'object') {
            restoredAccumulated = Math.max(0, Number(parsedTimer.accumulatedMs) || 0);
            if (typeof parsedTimer.startedAt === 'number' && Number.isFinite(parsedTimer.startedAt) && parsedTimer.startedAt > 0) {
              restoredStartedAt = parsedTimer.startedAt;
            }
          }

          if (restoredIsTrading) {
            if (restoredStartedAt === null) {
              restoredStartedAt = Date.now();
            }
          } else if (restoredStartedAt !== null) {
            restoredAccumulated += Math.max(0, Date.now() - restoredStartedAt);
            restoredStartedAt = null;
          }

          const nextTimer = { accumulatedMs: restoredAccumulated, startedAt: restoredStartedAt };
          tradeTimerRef.current = nextTimer;
          setTradeTimer(nextTimer);
        } catch (timerErr) {
          console.error('Failed to restore trade timer:', timerErr);
        }

        if (savedAuth) {
          const parsedAuth = JSON.parse(savedAuth);
          if (parsedAuth.isLoggedIn && parsedAuth.accounts?.length > 0) {
            const targetAccId = activeSnapshot?.activeAccountId || (proto.isSaveSettingsEnabled ? savedPrefs?.activeAccountId : undefined);
            const targetAccIdx = typeof activeSnapshot?.activeAccountIndex === 'number'
              ? activeSnapshot.activeAccountIndex
              : (proto.isSaveSettingsEnabled ? savedPrefs?.activeAccountIndex : undefined);

            if (targetAccId || typeof targetAccIdx === 'number') {
              let resolvedIdx = -1;
              if (targetAccId) {
                resolvedIdx = parsedAuth.accounts.findIndex((a: any) => a.account_id === targetAccId);
              }
              if (resolvedIdx < 0 && typeof targetAccIdx === 'number' && parsedAuth.accounts[targetAccIdx]) {
                resolvedIdx = targetAccIdx;
              }
              if (resolvedIdx >= 0) {
                const chosenAcc = parsedAuth.accounts[resolvedIdx];
                parsedAuth.activeAccountIndex = resolvedIdx;
                parsedAuth.isVirtual = chosenAcc.is_virtual;
                parsedAuth.balance = chosenAcc.balance;
                parsedAuth.currency = chosenAcc.currency;
              }
            }

            let hasToken = Boolean(getSessionToken());
            if (!IS_STATIC_HOST) {
              try {
                const sessionRes = await fetch('/api/deriv/login', { cache: 'no-store' });
                const sessionData = await sessionRes.json();
                if (!isMounted) return;
                hasToken = Boolean(sessionData.authenticated) || hasToken;
              } catch (sessionCheckErr) {
                console.error('Session check error during init:', sessionCheckErr);
                // Keep existing session on transient startup network errors so reconnect can resume once online
                hasToken = Boolean(parsedAuth.isLoggedIn);
              }
            }

            if (hasToken) {
              // Silently hydrate backend payout checklist in background (when backend API exists)
              if (!IS_STATIC_HOST) {
                const sessionTokenForChecklist = getSessionToken();
                fetch('/api/deriv/payout-checklist', {
                  cache: 'no-store',
                  credentials: 'same-origin',
                  headers: sessionTokenForChecklist ? { Authorization: `Bearer ${sessionTokenForChecklist}` } : {},
                })
                  .then((res) => (res.ok ? res.json() : null))
                  .then((data) => {
                    if (!isMounted || !data?.ok || !data.checklist) return;
                    const mergedChecklist = { ...payoutChecklistRef.current };
                    const mergedYields = { ...contractYieldsRef.current };
                    Object.entries(data.checklist as Record<string, PayoutChecklistEntry>).forEach(([k, entry]) => {
                      if (!entry || !Number.isFinite(entry.payoutRatio) || entry.payoutRatio <= 0.01) return;
                      const existing = mergedChecklist[k];
                      if (!existing || entry.verified || entry.updatedAt > existing.updatedAt) {
                        mergedChecklist[k] = entry;
                        mergedYields[k] = entry.payoutRatio;
                      }
                    });
                    payoutChecklistRef.current = mergedChecklist;
                    setPayoutChecklist(mergedChecklist);
                    contractYieldsRef.current = mergedYields;
                    setContractYields(mergedYields);
                  })
                  .catch(() => {});
              }

              setAuthState(parsedAuth);
              const activeAcc = parsedAuth.accounts[parsedAuth.activeAccountIndex] || parsedAuth.accounts[0];
              if (activeAcc) {
                connect(activeAcc.account_id);
              }
              if (recoverySnapshot) {
                if (recoverySnapshot.reason === 'tp' || recoverySnapshot.reason === 'sl') {
                  const isTp = recoverySnapshot.reason === 'tp';
                  const delta = Number(recoverySnapshot.sessionDelta) || 0;
                  const tot = Number(recoverySnapshot.updatedTotalPnl) || 0;
                  const sNum = Number(recoverySnapshot.sessionNumber) || 1;
                  const resumed = Boolean(recoverySnapshot.isMonitoring || recoverySnapshot.isMonitoringDex);
                  toast({
                    title: `${isTp ? 'Take Profit' : 'Stop Loss'} Hit · Session #${sNum}`,
                    description: `Session ${delta >= 0 ? '+' : ''}$${delta.toFixed(2)} added to Total PnL (${tot >= 0 ? '+' : ''}$${tot.toFixed(2)}). ${resumed ? 'Refreshed & continuing trading.' : 'Session refreshed.'}`,
                  });
                } else {
                  toast({
                    title: 'Connection Restored',
                    description: 'System auto-refreshed and trading state has resumed.',
                  });
                }
              }
            } else {
              localStorage.removeItem('deriv_auth');
              setAuthState({ isLoggedIn: false, isAdmin: false, accounts: [], activeAccountIndex: 0 });
            }
          } else {
            setAuthState(parsedAuth);
          }
        }
      } catch (err) {
        console.error('Failed to restore persisted Deriv state from localStorage:', err);
      } finally {
        if (isMounted) setIsInitializing(false);
      }
    };

    initSession();
    return () => {
      isMounted = false;
    };
  }, []);

  // Browser online/offline event watchers + Two-Tier Persistent WebSocket / Complete-Disconnect Auto-Refresh
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleOffline = () => {
      activeTradeControllersRef.current.forEach((ctrl) => ctrl.abort());
      activeTradeControllersRef.current.clear();
      if (pendingTradesRef.current.length === 0) {
        isAutoTradingRef.current = false;
        setIsAutoTrading(false);
      }

      if (!authStateRef.current.isLoggedIn) {
        setNetworkStrength(0);
        setNetworkLatencyMs(null);
        setNetworkQuality('offline');
        setNetworkGlitchState(true);
        return;
      }

      hasCeasedCompletelyRef.current = true;
      if (disconnectedAtRef.current === null) {
        disconnectedAtRef.current = Date.now();
      }
      writeRecoverySnapshot();
      setIsConnected(false);
      setNetworkStrength(0);
      setNetworkLatencyMs(null);
      setNetworkQuality('offline');
      setNetworkGlitchState(true);
      setIsReconnecting(true);
      if (ws.current) {
        isIntentionalCloseRef.current = true;
        ws.current.onclose = null;
        ws.current.onerror = null;
        ws.current.close();
        ws.current = null;
        isIntentionalCloseRef.current = false;
      }
    };

    const handleOnlineCheck = () => {
      if (ws.current && ws.current.readyState === WebSocket.OPEN && networkGlitchRef.current) {
        pingSentAtRef.current = performance.now();
        try {
          ws.current.send(JSON.stringify({ ping: 1 }));
        } catch {}
      }
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnlineCheck);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnlineCheck);
    };
  }, [writeRecoverySnapshot, setNetworkGlitchState]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!authState.isLoggedIn || isConnected || isInitializing || isAuthorizing) {
      if (isConnected) {
        setRefreshCountdown(null);
        setIsReconnecting(false);
      }
      return;
    }

    let cancelled = false;
    let countdown = 5;
    setIsReconnecting(true);
    setRefreshCountdown(hasCeasedCompletelyRef.current ? countdown : null);

    const attemptRecovery = async () => {
      if (
        cancelled ||
        isConnectingWsRef.current ||
        isProbingRecoveryRef.current ||
        isRecoveringReloadRef.current ||
        isUnloadingRef.current
      ) {
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        hasCeasedCompletelyRef.current = true;
        return;
      }

      const currentAuth = authStateRef.current;
      const activeAcc = currentAuth.accounts[currentAuth.activeAccountIndex] || currentAuth.accounts[0];
      const accountId = activeAccountIdRef.current || activeAcc?.account_id;
      if (!accountId) return;

      // Tier 1: While network is merely low/weak (< 5 failed reconnects & < 45s),
      // persistently reconnect the WebSocket in-place WITHOUT refreshing/restarting the system.
      const elapsedDisconnect = disconnectedAtRef.current ? Date.now() - disconnectedAtRef.current : 0;
      if (!hasCeasedCompletelyRef.current && failedReconnectAttemptsRef.current < 5 && elapsedDisconnect < 45000) {
        setRefreshCountdown(null);
        await connect(accountId, { silent: true });
        return;
      }

      // Tier 2: Connection has completely failed / disconnected beyond recovery ->
      // probe backend connectivity until network & Deriv WebSocket are restored, then auto-refresh to resume trading.
      hasCeasedCompletelyRef.current = true;
      isProbingRecoveryRef.current = true;
      try {
        const sessionToken = getSessionToken();
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 10000);
        let otpStatus = 0;
        let otpOk = false;
        let otpData: any = null;
        try {
          if (IS_STATIC_HOST) {
            if (!sessionToken) {
              otpStatus = 401;
            } else {
              const directOtp = await directDerivWsOtp(accountId, sessionToken, controller.signal);
              otpStatus = directOtp.status;
              otpOk = directOtp.ok;
              otpData = directOtp;
            }
          } else {
            const otpRes = await fetch('/api/deriv/ws-otp', {
              method: 'POST',
              cache: 'no-store',
              signal: controller.signal,
              headers: {
                'Content-Type': 'application/json',
                ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {})
              },
              body: JSON.stringify({ account_id: accountId })
            });
            otpStatus = otpRes.status;
            otpOk = otpRes.ok;
            if (otpRes.ok) {
              otpData = await otpRes.json();
            }
          }
        } finally {
          clearTimeout(timeoutId);
        }

        if (cancelled) return;

        if (otpStatus === 401) {
          patRef.current = null;
          sessionStorage.removeItem('deriv_pat_session');
          sessionStorage.removeItem(RECOVERY_SNAPSHOT_KEY);
          localStorage.removeItem('deriv_auth');
          setAuthState({ isLoggedIn: false, isAdmin: false, accounts: [], activeAccountIndex: 0 });
          setIsReconnecting(false);
          setRefreshCountdown(null);
          return;
        }

        if (!otpOk) return;
        if (!otpData?.ws_url || cancelled) return;

        // Confirm live Deriv WebSocket handshake succeeds before triggering backend/session refresh
        const wsHealthy = await new Promise<boolean>((resolve) => {
          let settled = false;
          const finish = (ok: boolean) => {
            if (settled) return;
            settled = true;
            clearTimeout(wsTimer);
            try {
              probeWs.onopen = null;
              probeWs.onerror = null;
              probeWs.onclose = null;
              if (probeWs.readyState === WebSocket.OPEN || probeWs.readyState === WebSocket.CONNECTING) {
                probeWs.close();
              }
            } catch {}
            resolve(ok);
          };

          const probeWs = new WebSocket(otpData.ws_url);
          const wsTimer = setTimeout(() => finish(false), 10000);
          probeWs.onopen = () => finish(true);
          probeWs.onerror = () => finish(false);
          probeWs.onclose = () => finish(false);
        });

        if (cancelled || !wsHealthy) return;

        // Network & WebSocket confirmed restored after complete outage: persist trading state & auto-refresh
        writeRecoverySnapshot();
        isRecoveringReloadRef.current = true;
        isIntentionalCloseRef.current = true;
        isUnloadingRef.current = true;
        window.location.reload();
      } catch {
        // Still offline/unreachable; keep probing quietly in background
      } finally {
        isProbingRecoveryRef.current = false;
      }
    };

    const handleOnline = () => {
      if (hasCeasedCompletelyRef.current) {
        countdown = 1;
        setRefreshCountdown(1);
      }
      attemptRecovery();
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        attemptRecovery();
      }
    };

    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibility);

    // Try Tier 1 persistent reconnect after short delay, or run Tier 2 countdown when completely disconnected
    let tier1Timer: NodeJS.Timeout | null = null;
    if (!hasCeasedCompletelyRef.current) {
      tier1Timer = setTimeout(() => {
        attemptRecovery();
      }, 1500);
    }

    const timer = setInterval(() => {
      if (cancelled || isRecoveringReloadRef.current) return;
      if (isConnectingWsRef.current || isProbingRecoveryRef.current) return;

      if (!hasCeasedCompletelyRef.current) {
        setRefreshCountdown(null);
        attemptRecovery();
        return;
      }

      countdown -= 1;
      if (countdown <= 0) {
        setRefreshCountdown(0);
        attemptRecovery();
        countdown = 5;
      } else {
        setRefreshCountdown(countdown);
      }
    }, 1000);

    return () => {
      cancelled = true;
      if (tier1Timer) clearTimeout(tier1Timer);
      clearInterval(timer);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [authState.isLoggedIn, isConnected, isInitializing, isAuthorizing, connect, getSessionToken, writeRecoverySnapshot]);

  // Continuously persist trade history until user clicks Clear Trade History
  useEffect(() => {
    if (!isInitializing && !isSessionResettingRef.current && typeof window !== 'undefined') {
      try {
        localStorage.setItem(TRADE_HISTORY_STORAGE_KEY, JSON.stringify(history.slice(0, 500)));
      } catch (err) {
        console.error('Failed to persist trade history:', err);
      }
    }
  }, [history, isInitializing]);

  // Sync Trade Duration Timer with Start/Stop state (only resets on Clear Trade History)
  useEffect(() => {
    if (isInitializing || isSessionResettingRef.current) return;
    const isTradingRunning = isMonitoring || isMonitoringDex;
    setTradeTimer((prev) => {
      if (isTradingRunning) {
        if (prev.startedAt !== null) return prev;
        const next = { ...prev, startedAt: Date.now() };
        tradeTimerRef.current = next;
        return next;
      } else {
        if (prev.startedAt === null) return prev;
        const next = {
          accumulatedMs: prev.accumulatedMs + Math.max(0, Date.now() - prev.startedAt),
          startedAt: null,
        };
        tradeTimerRef.current = next;
        return next;
      }
    });
  }, [isMonitoring, isMonitoringDex, isInitializing]);

  // Continuously persist Trade Timer across refreshes and glitches
  useEffect(() => {
    tradeTimerRef.current = tradeTimer;
    if (!isInitializing && !isSessionResettingRef.current && typeof window !== 'undefined') {
      try {
        if (tradeTimer.accumulatedMs === 0 && tradeTimer.startedAt === null) {
          localStorage.removeItem(TRADE_TIMER_STORAGE_KEY);
        } else {
          localStorage.setItem(TRADE_TIMER_STORAGE_KEY, JSON.stringify(tradeTimer));
        }
      } catch (err) {
        console.error('Failed to persist trade timer:', err);
      }
    }
  }, [tradeTimer, isInitializing]);

  // Continuously persist live trading state so Start Trading and martingale/shift progress survive any refresh
  useEffect(() => {
    if (!isInitializing && !isSessionResettingRef.current && authState.isLoggedIn && typeof window !== 'undefined') {
      try {
        const activeAcc = authState.accounts[authState.activeAccountIndex];
        localStorage.setItem(
          LIVE_TRADING_STATE_KEY,
          JSON.stringify({
            savedAt: Date.now(),
            selectedSymbol,
            activeRobotId,
            strategyType,
            strategyParams,
            executionSettings,
            isBotEnabled,
            isHunterEnabled,
            isMonitoring,
            isMonitoringDex,
            currentMartingaleLevel,
            consecutiveRealLosses,
            isVirtualShifted,
            ratioRecoveryState,
            activeAccountIndex: authState.activeAccountIndex,
            activeAccountId: activeAcc?.account_id,
          })
        );
        localStorage.setItem(RATIO_RECOVERY_STATE_KEY, JSON.stringify(ratioRecoveryState));
      } catch (err) {
        console.error('Failed to persist live trading state:', err);
      }
    }
  }, [
    isInitializing,
    authState,
    selectedSymbol,
    activeRobotId,
    strategyType,
    strategyParams,
    executionSettings,
    isBotEnabled,
    isHunterEnabled,
    isMonitoring,
    isMonitoringDex,
    currentMartingaleLevel,
    consecutiveRealLosses,
    isVirtualShifted,
    ratioRecoveryState,
  ]);

  // Automatically fetch live Deriv contract proposals whenever connected, market, or barriers change
  useEffect(() => {
    if (!isConnected) return;
    const overB = parseInt(strategyParams.overBarrier || '4', 10);
    const underB = parseInt(strategyParams.underBarrier || '5', 10);
    const dexB = parseInt(strategyParams.dexBarrier ?? '4', 10);
    const matchD = parseInt(strategyParams.matchDigit || '0', 10);

    const requests: Array<{ type: string; barrier?: number }> = [
      { type: 'EVEN' },
      { type: 'ODD' },
      { type: 'OVER', barrier: Number.isNaN(overB) ? 4 : overB },
      { type: 'UNDER', barrier: Number.isNaN(underB) ? 5 : underB },
    ];

    if (!Number.isNaN(dexB)) {
      requests.push({ type: 'OVER', barrier: dexB });
      requests.push({ type: 'UNDER', barrier: 9 - dexB });
    }
    if (!Number.isNaN(matchD)) {
      requests.push({ type: 'MATCH', barrier: matchD });
    }

    const timers: NodeJS.Timeout[] = [];
    requests.forEach((req, idx) => {
      const t = setTimeout(() => {
        fetchProposal(req.type, req.barrier);
      }, 180 + idx * 140);
      timers.push(t);
    });

    return () => {
      timers.forEach((t) => clearTimeout(t));
    };
  }, [
    isConnected,
    selectedSymbol,
    activeRobotId,
    strategyType,
    strategyParams.overBarrier,
    strategyParams.underBarrier,
    strategyParams.dexBarrier,
    strategyParams.matchDigit,
    fetchProposal,
  ]);

  useEffect(() => {
    if (!isInitializing && !isSessionResettingRef.current) {
      localStorage.setItem('deriv_auth', JSON.stringify(authState));
      localStorage.setItem('deriv_protocol', JSON.stringify(sessionProtocol));

      if (sessionProtocol.isSaveSettingsEnabled) {
        writeSavedSettingsSnapshot();
      }
    }
  }, [
    authState,
    selectedSymbol,
    activeRobotId,
    strategyType,
    strategyParams,
    executionSettings,
    isBotEnabled,
    isHunterEnabled,
    sessionProtocol,
    isInitializing,
    writeSavedSettingsSnapshot,
  ]);

  const setSaveSettingsEnabled = useCallback((enabled: boolean) => {
    const nextProtocol: SessionProtocolSettings = {
      ...sessionProtocol,
      isSaveSettingsEnabled: enabled,
    };
    setSessionProtocol(nextProtocol);
    if (typeof window !== 'undefined') {
      localStorage.setItem('deriv_protocol', JSON.stringify(nextProtocol));
      localStorage.setItem('deriv_auth', JSON.stringify(authState));
    }

    if (enabled) {
      writeSavedSettingsSnapshot();
      toast({
        title: 'Save Settings Enabled',
        description: 'Trading settings, selected market, and account type will persist across page refreshes.',
      });
    } else {
      clearSavedSettingsSnapshot();
      toast({
        title: 'Save Settings Disabled',
        description: 'Saved configuration lock cleared. Future refreshes will use default trading settings.',
      });
    }
  }, [sessionProtocol, authState, writeSavedSettingsSnapshot, clearSavedSettingsSnapshot]);

  useEffect(() => {
    if (!isMonitoring) {
      lastDigitMatchEpochRef.current = null;
      lastAiTradeEpochRef.current = null;
      lastMagicBoxEpochRef.current = null;
    }
  }, [isMonitoring]);

  useEffect(() => {
    if (!isConnected || networkGlitch || networkGlitchRef.current || !isMonitoring || activeRobotId !== 'digit_match' || isAutoTrading || isAutoTradingRef.current || pendingTradesRef.current.length > 0) return;
    if (currentTicks.length === 0) return;

    const latestTick = currentTicks[0];
    const tickKey = latestTick.id || latestTick.epoch;
    if (lastDigitMatchEpochRef.current === tickKey) return;

    const hunterLimit = Math.max(1, parseInt(settingsRef.current.hunterCount || '3', 10) || 3);
    if (
      isHunterEnabled &&
      isHunterActiveRef.current &&
      settingsRef.current.isHunterCountEnabled &&
      dexHunterCountRef.current >= hunterLimit
    ) {
      isHunterActiveRef.current = false;
      setIsHunterActive(false);
      isLastTradeHunterRef.current = false;
      lastHunterTradeRef.current = null;
      lastHunterMatchTargetsRef.current = [];
      dexHunterCountRef.current = 0;
      setDexHunterCount(0);
      lastDigitMatchEpochRef.current = tickKey;
      return;
    }

    const hunterKickstarted = isHunterEnabled && isHunterActiveRef.current;
    let targets: number[] = [];

    if (hunterKickstarted) {
      if (strategyParams.matchStrategy === 'exit_digit') {
        const exitDigit = getDigit(latestTick.quote, selectedSymbol);
        if (!Number.isNaN(exitDigit)) targets = [exitDigit];
      } else if (lastHunterMatchTargetsRef.current.length > 0) {
        targets = lastHunterMatchTargetsRef.current;
      } else if (strategyParams.matchStrategy === 'input') {
        targets = (strategyParams.matchDigitsToTrade || '')
          .split(',')
          .map((s) => parseInt(s.trim(), 10))
          .filter((n) => !Number.isNaN(n) && n >= 0 && n <= 9);
      } else {
        const analyzeCount = Math.max(1, Math.min(5, parseInt(executionSettings.digitsToAnalyze || '1', 10) || 1));
        targets = matchedDigits.slice(0, analyzeCount);
      }
    } else if (strategyParams.matchStrategy === 'scanner') {
      const samplesCount = Math.max(1, parseInt(executionSettings.tickSample || '30', 10) || 30);
      const analyzeCount = Math.max(1, Math.min(5, parseInt(executionSettings.digitsToAnalyze || '1', 10) || 1));
      if (currentTicks.length < samplesCount || matchedDigits.length < analyzeCount) return;
      targets = matchedDigits.slice(0, analyzeCount);
    } else if (strategyParams.matchStrategy === 'input') {
      const digitsToTrade = (strategyParams.matchDigitsToTrade || '')
        .split(',')
        .map((s) => parseInt(s.trim(), 10))
        .filter((n) => !Number.isNaN(n) && n >= 0 && n <= 9);
      const entryDigits = (strategyParams.matchEntryDigits || '')
        .split(',')
        .map((s) => parseInt(s.trim(), 10))
        .filter((n) => !Number.isNaN(n) && n >= 0 && n <= 9);
      const entryCount = Math.max(1, parseInt(strategyParams.matchEntryCount || '1', 10) || 1);

      if (digitsToTrade.length === 0 || entryDigits.length === 0 || currentTicks.length < entryCount) return;
      const recentDigits = currentTicks.slice(0, entryCount).map((t) => getDigit(t.quote, selectedSymbol));
      const entryMet = recentDigits.every((d) => entryDigits.includes(d));
      if (!entryMet) return;
      targets = digitsToTrade;
    } else if (strategyParams.matchStrategy === 'exit_digit') {
      const exitDigit = getDigit(latestTick.quote, selectedSymbol);
      if (Number.isNaN(exitDigit)) return;
      targets = [exitDigit];
    }

    if (targets.length === 0) return;

    lastHunterMatchTargetsRef.current = targets;
    isLastTradeHunterRef.current = hunterKickstarted;
    lastDigitMatchEpochRef.current = tickKey;
    isAutoTradingRef.current = true;
    setIsAutoTrading(true);

    Promise.all(targets.map((digit) => placeTrade({ type: 'match', barrier: digit })))
      .then((trades) => {
        const openTrades = trades.filter(
          (t): t is TradeHistoryItem =>
            Boolean(t) && t!.status === 'open' && !pendingTradesRef.current.some((p) => p.id === t!.id)
        );
        if (openTrades.length > 0) {
          pendingTradesRef.current = [...pendingTradesRef.current, ...openTrades];
        } else if (pendingTradesRef.current.length === 0) {
          isAutoTradingRef.current = false;
          setIsAutoTrading(false);
        }
      })
      .catch((err) => {
        console.error('Digit Match auto-trade error:', err);
        isAutoTradingRef.current = false;
        setIsAutoTrading(false);
      });
  }, [
    isConnected,
    networkGlitch,
    isMonitoring,
    activeRobotId,
    isAutoTrading,
    isHunterEnabled,
    isHunterActive,
    currentTicks,
    matchedDigits,
    selectedSymbol,
    strategyParams.matchStrategy,
    strategyParams.matchDigitsToTrade,
    strategyParams.matchEntryDigits,
    strategyParams.matchEntryCount,
    executionSettings.tickSample,
    executionSettings.digitsToAnalyze,
    placeTrade,
  ]);

  useEffect(() => {
    if (!isMonitoring || activeRobotId !== 'ai_trade') {
      aiSignalLatchRef.current = { over: false, under: false };
      return;
    }
    if (currentTicks.length === 0) return;

    const targetMissing = Math.max(1, parseInt(strategyParams.aiMissingDigitsCount || '3', 10) || 3);
    const rawSample = parseInt(String(executionSettings.tickSample || '').trim(), 10);
    const samplesCount = Number.isFinite(rawSample) && rawSample >= 1 ? rawSample : 20;
    const hasEnoughTicks = currentTicks.length >= samplesCount;

    const overMissing = hasEnoughTicks ? aiGaps.over.length : 0;
    const underMissing = hasEnoughTicks ? aiGaps.under.length : 0;
    const overQualifies = hasEnoughTicks && overMissing >= targetMissing;
    const underQualifies = hasEnoughTicks && underMissing >= targetMissing;

    // Reset direction latch once that missing-digit condition breaks (< targetMissing),
    // so the bot takes strictly 1 trade per signal (when Hunter is off) and waits for a new pattern.
    if (!overQualifies) {
      aiSignalLatchRef.current.over = false;
    }
    if (!underQualifies) {
      aiSignalLatchRef.current.under = false;
    }

    if (!isConnected || networkGlitch || networkGlitchRef.current || isAutoTrading || isAutoTradingRef.current || pendingTradesRef.current.length > 0) return;

    const latestTick = currentTicks[0];
    const tickKey = latestTick.id || latestTick.epoch;
    if (lastAiTradeEpochRef.current === tickKey) return;

    const hunterLimit = Math.max(1, parseInt(settingsRef.current.hunterCount || '3', 10) || 3);
    if (
      isHunterEnabled &&
      isHunterActiveRef.current &&
      settingsRef.current.isHunterCountEnabled &&
      dexHunterCountRef.current >= hunterLimit
    ) {
      isHunterActiveRef.current = false;
      setIsHunterActive(false);
      isLastTradeHunterRef.current = false;
      lastHunterTradeRef.current = null;
      lastHunterMatchTargetsRef.current = [];
      dexHunterCountRef.current = 0;
      setDexHunterCount(0);
      lastAiTradeEpochRef.current = tickKey;
      return;
    }

    const hunterKickstarted = isHunterEnabled && isHunterActiveRef.current;
    let tradeParams: { type: string; barrier?: number };
    let latchedOverOnFire = false;
    let latchedUnderOnFire = false;

    if (hunterKickstarted && lastHunterTradeRef.current) {
      tradeParams = lastHunterTradeRef.current;
    } else {
      const freshOver = overQualifies && !aiSignalLatchRef.current.over;
      const freshUnder = underQualifies && !aiSignalLatchRef.current.under;
      if (!freshOver && !freshUnder) return;

      const tradeStrongerOver = freshOver && (!freshUnder || overMissing >= underMissing);
      if (strategyParams.aiScannerMode === 'even_odd') {
        tradeParams = { type: tradeStrongerOver ? 'even' : 'odd' };
      } else {
        const parsedOverB = parseInt(strategyParams.overBarrier ?? '4', 10);
        const safeOverB = Number.isFinite(parsedOverB) ? Math.max(0, Math.min(8, parsedOverB)) : 4;
        const parsedUnderB = parseInt(strategyParams.underBarrier ?? '5', 10);
        const safeUnderB = Number.isFinite(parsedUnderB) ? Math.max(1, Math.min(9, parsedUnderB)) : 5;
        tradeParams = tradeStrongerOver
          ? { type: 'over', barrier: safeOverB }
          : { type: 'under', barrier: safeUnderB };
      }

      if (overQualifies && !aiSignalLatchRef.current.over) {
        aiSignalLatchRef.current.over = true;
        latchedOverOnFire = true;
      }
      if (underQualifies && !aiSignalLatchRef.current.under) {
        aiSignalLatchRef.current.under = true;
        latchedUnderOnFire = true;
      }
    }

    lastHunterTradeRef.current = tradeParams;
    isLastTradeHunterRef.current = hunterKickstarted;
    lastAiTradeEpochRef.current = tickKey;
    isAutoTradingRef.current = true;
    setIsAutoTrading(true);
    placeTrade(tradeParams)
      .then((trade) => {
        if (trade) {
          if (trade.status === 'open') {
            if (!pendingTradesRef.current.some((p) => p.id === trade.id)) {
              pendingTradesRef.current = [...pendingTradesRef.current, trade];
            }
          } else if (pendingTradesRef.current.length === 0) {
            isAutoTradingRef.current = false;
            setIsAutoTrading(false);
          }
        } else {
          if (latchedOverOnFire) aiSignalLatchRef.current.over = false;
          if (latchedUnderOnFire) aiSignalLatchRef.current.under = false;
          isAutoTradingRef.current = false;
          setIsAutoTrading(false);
        }
      })
      .catch((err) => {
        console.error('AI Trade scanner auto-trade error:', err);
        if (latchedOverOnFire) aiSignalLatchRef.current.over = false;
        if (latchedUnderOnFire) aiSignalLatchRef.current.under = false;
        isAutoTradingRef.current = false;
        setIsAutoTrading(false);
      });
  }, [
    isConnected,
    networkGlitch,
    isMonitoring,
    activeRobotId,
    isAutoTrading,
    isHunterEnabled,
    isHunterActive,
    currentTicks,
    aiGaps,
    executionSettings.tickSample,
    strategyParams.aiMissingDigitsCount,
    strategyParams.aiScannerMode,
    strategyParams.overBarrier,
    strategyParams.underBarrier,
    placeTrade,
  ]);

  useEffect(() => {
    if (!isConnected || networkGlitch || networkGlitchRef.current || !isMonitoring || activeRobotId !== 'magic_box' || !magicSignal || isAutoTrading || isAutoTradingRef.current || pendingTradesRef.current.length > 0) return;
    if (currentTicks.length === 0) return;
    const latestTick = currentTicks[0];
    const tickKey = latestTick.id || latestTick.epoch;
    if (lastMagicBoxEpochRef.current === tickKey) return;

    const parsedOver = parseInt(strategyParams.overBarrier || '4', 10);
    const parsedUnder = parseInt(strategyParams.underBarrier || '5', 10);
    const barrier =
      magicSignal.barrier !== undefined
        ? magicSignal.barrier
        : magicSignal.type === 'over'
          ? (Number.isFinite(parsedOver) ? parsedOver : 4)
          : magicSignal.type === 'under'
            ? (Number.isFinite(parsedUnder) ? parsedUnder : 5)
            : undefined;
    lastMagicBoxEpochRef.current = tickKey;
    isAutoTradingRef.current = true;
    setIsAutoTrading(true);
    placeTrade({ type: magicSignal.type, barrier }).then(trade => {
      if (trade) {
        if (trade.status === 'open') {
          if (!pendingTradesRef.current.some((p) => p.id === trade.id)) {
            pendingTradesRef.current = [...pendingTradesRef.current, trade];
          }
        } else if (pendingTradesRef.current.length === 0) {
          isAutoTradingRef.current = false;
          setIsAutoTrading(false);
        }
      } else {
        isAutoTradingRef.current = false;
        setIsAutoTrading(false);
      }
    }).catch(err => {
      console.error('Magic Box auto-trade error:', err);
      isAutoTradingRef.current = false;
      setIsAutoTrading(false);
    });
  }, [magicSignal, isConnected, networkGlitch, isMonitoring, activeRobotId, isAutoTrading, currentTicks, strategyParams.overBarrier, strategyParams.underBarrier, placeTrade]);

  const syncDerivSettlements = useCallback(() => {
    proposalSentAtRef.current = {};
    const overB = parseInt(strategyParamsRef.current.overBarrier || '4', 10);
    const underB = parseInt(strategyParamsRef.current.underBarrier || '5', 10);
    const dexB = parseInt(strategyParamsRef.current.dexBarrier ?? '4', 10);
    fetchProposal('EVEN');
    fetchProposal('ODD');
    if (!Number.isNaN(overB)) fetchProposal('OVER', overB);
    if (!Number.isNaN(underB)) fetchProposal('UNDER', underB);
    if (!Number.isNaN(dexB)) {
      fetchProposal('OVER', dexB);
      fetchProposal('UNDER', 9 - dexB);
    }
  }, [fetchProposal]);

  return (
    <DerivContext.Provider value={{ 
      authState, markets, currentTicks, history, selectedSymbol, setSelectedSymbol, 
      strategyType, setStrategyType, strategyParams, 
      setStrategyParams: (p) => setStrategyParams(v => ({...v, ...p})), 
      executionSettings, setExecutionSettings: (s) => {
        if (s.isRatioRecoveryEnabled === false) {
          ratioRecoveryStateRef.current = { ...DEFAULT_RATIO_RECOVERY_STATE };
          setRatioRecoveryState(DEFAULT_RATIO_RECOVERY_STATE);
          if (typeof window !== 'undefined') {
            localStorage.removeItem(RATIO_RECOVERY_STATE_KEY);
          }
        }
        setExecutionSettings(v => ({...v, ...s}));
      }, 
      sessionProtocol, setSessionProtocol: (p) => setSessionProtocol(v => ({...v, ...p})), 
      setSaveSettingsEnabled,
      login, 
      adminLogin: (email, pass) => email === 'admin' && pass === 'password', 
      logout, 
      placeTrade: async (p) => {
        isAutoTradingRef.current = true;
        setIsAutoTrading(true);
        const t = await placeTrade(p);
        if (t) {
          if (t.status === 'open') {
            if (!pendingTradesRef.current.some((item) => item.id === t.id)) {
              pendingTradesRef.current = [...pendingTradesRef.current, t];
            }
          } else if (pendingTradesRef.current.length === 0) {
            isAutoTradingRef.current = false;
            setIsAutoTrading(false);
          }
        } else {
          isAutoTradingRef.current = false;
          setIsAutoTrading(false);
        }
      }, 
      clearHistory: () => {
        setHistory([]);
        historyRef.current = [];
        dexHunterCountRef.current = 0;
        setDexHunterCount(0);
        ratioRecoveryStateRef.current = { ...DEFAULT_RATIO_RECOVERY_STATE };
        setRatioRecoveryState(DEFAULT_RATIO_RECOVERY_STATE);
        const isTradingRunning = isMonitoringRef.current || isMonitoringDexRef.current;
        const resetTimer = isTradingRunning
          ? { accumulatedMs: 0, startedAt: Date.now() }
          : { accumulatedMs: 0, startedAt: null };
        tradeTimerRef.current = resetTimer;
        setTradeTimer(resetTimer);
        if (typeof window !== 'undefined') {
          localStorage.removeItem(TRADE_HISTORY_STORAGE_KEY);
          localStorage.removeItem(RATIO_RECOVERY_STATE_KEY);
          if (isTradingRunning) {
            localStorage.setItem(TRADE_TIMER_STORAGE_KEY, JSON.stringify(resetTimer));
          } else {
            localStorage.removeItem(TRADE_TIMER_STORAGE_KEY);
          }
        }
      }, 
      isAutoTrading, isBotEnabled, setIsBotEnabled, isHunterEnabled, isHunterActive, setIsHunterEnabled, 
      isMonitoring,
      setIsMonitoring: (val) => {
        isHunterActiveRef.current = false;
        setIsHunterActive(false);
        isLastTradeHunterRef.current = false;
        lastHunterTradeRef.current = null;
        lastHunterMatchTargetsRef.current = [];
        dexHunterCountRef.current = 0;
        setDexHunterCount(0);
        aiSignalLatchRef.current = { over: false, under: false };
        if (val) {
          consecutiveRealLossesRef.current = 0;
          setConsecutiveRealLosses(0);
          isVirtualShiftedRef.current = false;
          setIsVirtualShifted(false);
        }
        setIsMonitoring(val);
      }, 
      stopBotSession: () => {
        isAutoTradingRef.current = false;
        setIsAutoTrading(false);
      }, switchAccount, 
      isInitializing, isAuthorizing, overrides: [], updateOverride: () => {}, 
      deleteOverride: () => {}, 
      dynamicPayout, dynamicOverPayout, dynamicUnderPayout, 
      dynamicOverPayouts, dynamicUnderPayouts, fetchProposal, 
      terminalMessage, setTerminalMessage, acknowledgeTerminalMessage: () => setTerminalMessage(null), 
      sessionStartingBalance: null, sessionStartTime: null, currentMartingaleLevel, 
      isWaitingForSignal: !magicSignal, activeRobotId, 
      setActiveRobotId: (id) => {
        isHunterActiveRef.current = false;
        setIsHunterActive(false);
        isLastTradeHunterRef.current = false;
        lastHunterTradeRef.current = null;
        lastHunterMatchTargetsRef.current = [];
        dexHunterCountRef.current = 0;
        setDexHunterCount(0);
        aiSignalLatchRef.current = { over: false, under: false };
        consecutiveRealLossesRef.current = 0;
        setConsecutiveRealLosses(0);
        isVirtualShiftedRef.current = false;
        setIsVirtualShifted(false);
        setActiveRobotId(id);
      }, 
      matchedDigits, protocolStatus: {
        message: (isMonitoring || isMonitoringDex) && (!isConnected || networkGlitch)
          ? 'NETWORK GLITCH · TRADING PAUSED (AUTO-RESUME)'
          : ((activeRobotId === 'calculation_dex' || activeRobotId === 'ai_trade') && executionSettings.isVirtualShiftsEnabled && isVirtualShifted)
            ? `VIRTUAL SHIFT ACTIVE (MTG LVL ${currentMartingaleLevel} PAUSED)`
            : executionSettings.isRatioRecoveryEnabled
              ? (ratioRecoveryState.mode === 0
                  ? (ratioRecoveryState.consecutiveLossesInMode > 0
                      ? `RATIO COUNT STAGE · LOSS $${ratioRecoveryState.defaultStageLoss.toFixed(2)} (${ratioRecoveryState.consecutiveLossesInMode}/${executionSettings.ratioConsecutivesToSwitch || '3'})`
                      : 'RATIO RECOVERY · COUNT STAGE')
                  : ratioRecoveryState.awaitingBaseWin
                    ? `RATIO STEP PAUSED · BASE STAKE UNTIL WIN · POOL $${ratioRecoveryState.modePoolTarget.toFixed(2)}`
                    : `RATIO STEP RECOVERY · POOL $${ratioRecoveryState.modePoolTarget.toFixed(2)} (STEP $${ratioRecoveryState.stepTargetProfit.toFixed(2)} / ${executionSettings.ratioStepRecovery || '3'})`)
              : ((activeRobotId === 'calculation_dex' || activeRobotId === 'ai_trade') && executionSettings.isVirtualShiftsEnabled)
                ? `REAL ACCOUNT · ${consecutiveRealLosses}/${Math.max(1, parseInt(executionSettings.virtualShifts || '2', 10) || 2)} LOSSES TO SHIFT · LVL ${currentMartingaleLevel}`
                : (isHunterEnabled && isHunterActive)
                  ? (executionSettings.isHunterCountEnabled
                      ? `HUNTER ACTIVE · RECOVERY STRIKES (${dexHunterCount}/${Math.max(1, parseInt(executionSettings.hunterCount || '3', 10) || 3)})`
                      : 'HUNTER ACTIVE · RECOVERY STRIKES')
                  : executionSettings.isAutoMartingaleEnabled && currentMartingaleLevel > 0
                    ? `AUTO MTG LVL ${currentMartingaleLevel} · RECOVER $${calcAutoMartingaleLoss(history, currentMartingaleLevel).toFixed(2)}`
                    : (currentMartingaleLevel > 0
                        ? `RECOVERY LEVEL ${currentMartingaleLevel}`
                        : (isHunterEnabled
                            ? 'HUNTER ARMED · WAITING FOR SIGNAL'
                            : 'BASE STRIKE ACTIVE')),
      },
      isConnected,
      isReconnecting,
      networkGlitch,
      networkStrength,
      networkLatencyMs,
      networkQuality,
      aiGaps,
      refreshCountdown,
      isAnalyzingDex, historicalAnalysis,
      isMonitoringDex,
      setIsMonitoringDex: (val) => {
        isHunterActiveRef.current = false;
        setIsHunterActive(false);
        isLastTradeHunterRef.current = false;
        lastHunterTradeRef.current = null;
        lastHunterMatchTargetsRef.current = [];
        dexHunterCountRef.current = 0;
        setDexHunterCount(0);
        if (val) {
          consecutiveRealLossesRef.current = 0;
          setConsecutiveRealLosses(0);
          isVirtualShiftedRef.current = false;
          setIsVirtualShifted(false);
        }
        setIsMonitoringDex(val);
      },
      dexHunterCount,
      highestPeakValue: 0,
      resetDexPeak: () => setHistoricalAnalysis(null),
      fetchHistoricalData,
      magicSignal,
      savedTokens,
      removeSavedToken,
      tradeTimer,
      isTradingActive: isMonitoring || isMonitoringDex,
      contractYields,
      getContractYield,
      ratioRecoveryState,
      totalPnlState,
      setTotalPnlEnabled: (enabled: boolean) => {
        const next: TotalPnlState = {
          ...totalPnlStateRef.current,
          isEnabled: enabled,
          ...(enabled ? {} : { resetEndsAt: null, resumeMonitoring: false, resumeMonitoringDex: false }),
        };
        totalPnlStateRef.current = next;
        setTotalPnlState(next);
        if (typeof window !== 'undefined' && !isSessionResettingRef.current) {
          try {
            localStorage.setItem(TOTAL_PNL_STORAGE_KEY, JSON.stringify(next));
          } catch (err) {
            console.error('Failed to persist Total PnL toggle:', err);
          }
        }
      },
      updateTotalPnlConfig: (config) => {
        const next: TotalPnlState = {
          ...totalPnlStateRef.current,
          ...config,
        };
        totalPnlStateRef.current = next;
        setTotalPnlState(next);
        if (typeof window !== 'undefined' && !isSessionResettingRef.current) {
          try {
            localStorage.setItem(TOTAL_PNL_STORAGE_KEY, JSON.stringify(next));
          } catch (err) {
            console.error('Failed to persist Total PnL config:', err);
          }
        }
      },
      resetTotalPnl: () => {
        const prev = totalPnlStateRef.current;
        const cleared: TotalPnlState = {
          ...DEFAULT_TOTAL_PNL_STATE,
          isEnabled: prev.isEnabled,
          targetAmount: prev.targetAmount,
          resetDurationMinutes: prev.resetDurationMinutes,
        };
        totalPnlStateRef.current = cleared;
        setTotalPnlState(cleared);
        const nextProto: SessionProtocolSettings = {
          ...sessionProtocolRef.current,
          cumulativeProfit: 0,
          cumulativeLoss: 0,
          sessionCount: 0,
        };
        sessionProtocolRef.current = nextProto;
        setSessionProtocol(nextProto);
        if (typeof window !== 'undefined') {
          if (cleared.isEnabled || cleared.targetAmount) {
            localStorage.setItem(TOTAL_PNL_STORAGE_KEY, JSON.stringify(cleared));
          } else {
            localStorage.removeItem(TOTAL_PNL_STORAGE_KEY);
          }
          localStorage.setItem('deriv_protocol', JSON.stringify(nextProto));
        }
        toast({
          title: 'Total PnL Reset',
          description: 'Total PnL, session count, and max consecutive have been reset to zero.',
        });
      },
      completeTotalPnlResetCooldown,
      payoutChecklist,
      syncDerivSettlements,
    }}>
      {children}
    </DerivContext.Provider>
  );
}

export const useDeriv = () => { const context = useContext(DerivContext); if (!context) throw new Error('useDeriv error'); return context; };
