
"use client";

import React from 'react';
import { useDeriv } from '@/components/deriv-provider';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Calculator, Play, Loader2, Binary, Layers, Target as HunterIcon, Microscope, Hash, TrendingUp, Square, Zap, History, ShieldAlert, Ghost, ArrowLeftRight, Percent, Crosshair } from 'lucide-react';
import { cn } from '@/lib/utils';
import { RatioRecoveryControl } from '@/components/dashboard/ratio-recovery-control';
import { calcAutoMartingaleLoss, calcRecoveryStake, getAutoMartingaleNextStake, getContractYieldKey } from '@/lib/ratio-recovery';

export function CalculationDexControls() {
  const { 
    strategyParams, setStrategyParams, 
    isAnalyzingDex, fetchHistoricalData,
    selectedSymbol, isMonitoringDex, setIsMonitoringDex,
    historicalAnalysis, executionSettings, setExecutionSettings,
    protocolStatus, history, currentMartingaleLevel,
    contractYields, payoutChecklist, getContractYield,
    isHunterEnabled, isHunterActive, setIsHunterEnabled, dexHunterCount
  } = useDeriv();

  const handleRunDiscovery = () => {
    const count = parseInt(strategyParams.dexTickCount || '1000');
    fetchHistoricalData(count);
  };

  const hasPatterns = historicalAnalysis && historicalAnalysis.discoveredPatterns.length > 0;
  const parsedBarrier = parseInt(strategyParams.dexBarrier ?? '4', 10);
  const dexOverBarrier = Number.isNaN(parsedBarrier) ? 4 : Math.max(0, Math.min(8, parsedBarrier));
  const dexUnderBarrier = 9 - dexOverBarrier;
  const baseStakeVal = Math.max(0.35, parseFloat(executionSettings.stake || '0.35') || 0.35);

  const dexContracts: Array<{ label: string; type: 'even' | 'odd' | 'over' | 'under'; barrier?: number }> =
    strategyParams.dexAnalysisMode === 'over_under'
      ? [
          { label: `OVER ${dexOverBarrier}`, type: 'over', barrier: dexOverBarrier },
          { label: `UNDER ${dexUnderBarrier}`, type: 'under', barrier: dexUnderBarrier },
        ]
      : [
          { label: 'EVEN', type: 'even' },
          { label: 'ODD', type: 'odd' },
        ];

  const bestOutcome = historicalAnalysis?.discoveredPatterns?.[0]?.bestOutcome || '';
  const activeContract = (() => {
    if (strategyParams.dexAnalysisMode === 'over_under') {
      if (bestOutcome.startsWith('UNDER')) return dexContracts[1];
      return dexContracts[0];
    }
    if (bestOutcome === 'ODD') return dexContracts[1];
    return dexContracts[0];
  })();

  const activePayoutRatio = getContractYield(activeContract.type, activeContract.barrier);
  const activeAccumLoss = calcAutoMartingaleLoss(history, currentMartingaleLevel);
  const nextAutoMtgStake = getAutoMartingaleNextStake(history, currentMartingaleLevel, baseStakeVal, activePayoutRatio);
  const firstRecoveryStake = calcRecoveryStake(baseStakeVal, activePayoutRatio);

  return (
    <Card className="shadow-md h-full border-primary/20 bg-card overflow-hidden">
      <CardHeader className="p-3 md:pb-4 border-b border-white/5 bg-background">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <CardTitle className="text-sm md:text-md font-bold flex items-center gap-2 text-foreground uppercase tracking-tight">
            <Calculator className="w-4 h-4 text-primary" />
            Neural Discovery Engine
          </CardTitle>
          <div className="flex items-center gap-2">
              <div
                className={cn(
                  "flex items-center gap-1.5 px-2.5 py-1 rounded-full border shadow-sm",
                  isHunterEnabled && isHunterActive
                    ? "bg-amber-500/15 border-amber-500/40"
                    : "bg-white/5 border-white/10"
                )}
                title="Waits for signal; activates only on loss and pauses immediately on win"
              >
                <HunterIcon className={cn("w-3 h-3", isHunterActive ? "text-amber-400 animate-pulse" : isHunterEnabled ? "text-primary" : "text-muted-foreground")} />
                <span className="text-[9px] font-bold uppercase text-foreground/80">
                  {isHunterEnabled && isHunterActive ? 'Hunter Live' : 'Hunter'}
                </span>
                <Switch checked={isHunterEnabled} onCheckedChange={setIsHunterEnabled} disabled={isMonitoringDex} className="h-4 w-8" />
              </div>
             <div className="px-3 py-1 bg-white/5 rounded-full border border-white/10 shadow-sm">
                <span className="text-[10px] font-black uppercase text-primary tracking-widest">{selectedSymbol.replace('R_', 'VOL ')}</span>
             </div>
          </div>
        </div>
      </CardHeader>
      <CardContent className="p-3 md:p-6 space-y-8">
        {/* Step 1: Core Financial Parameters */}
        <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
           <div className="space-y-1.5">
              <Label className="text-[9px] font-bold uppercase text-muted-foreground">Stake ($)</Label>
              <Input type="number" step="0.01" className="h-10 font-code font-bold bg-background border-white/10" value={executionSettings.stake} onChange={(e) => setExecutionSettings({ stake: e.target.value })} disabled={isMonitoringDex} />
           </div>
           <div className="space-y-1.5">
              <Label className="text-[9px] font-bold uppercase text-muted-foreground">Martingale</Label>
              <Input type="number" step="0.1" className="h-10 font-code font-bold bg-background border-white/10" value={executionSettings.martingale} onChange={(e) => setExecutionSettings({ martingale: e.target.value })} disabled={isMonitoringDex || executionSettings.isAutoMartingaleEnabled || executionSettings.isRatioRecoveryEnabled} />
           </div>
           <div className="space-y-1.5">
              <Label className="text-[9px] font-bold uppercase text-green-500">Take Profit</Label>
              <Input type="number" className="h-10 font-code font-bold border-green-500/30 bg-background" value={executionSettings.takeProfit} onChange={(e) => setExecutionSettings({ takeProfit: e.target.value })} disabled={isMonitoringDex} />
           </div>
           <div className="space-y-1.5">
              <Label className="text-[9px] font-bold uppercase text-red-500">Stop Loss</Label>
              <Input type="number" className="h-10 font-code font-bold border-red-500/30 bg-background" value={executionSettings.stopLoss} onChange={(e) => setExecutionSettings({ stopLoss: e.target.value })} disabled={isMonitoringDex} />
           </div>
           <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-1">
                <Label className="text-[9px] font-bold uppercase text-amber-400">Max Martingale</Label>
                {currentMartingaleLevel > 0 && (
                  <span className="text-[9px] font-code font-black text-amber-400 tabular-nums">
                    {currentMartingaleLevel}/{executionSettings.maxMartingale || '∞'}
                  </span>
                )}
              </div>
              <Input
                type="number"
                min="1"
                step="1"
                placeholder="e.g. 10"
                className="h-10 font-code font-bold border-amber-500/30 bg-background"
                value={executionSettings.maxMartingale ?? ''}
                onChange={(e) => {
                  const raw = e.target.value;
                  if (raw === '') {
                    setExecutionSettings({ maxMartingale: '' });
                    return;
                  }
                  const num = parseInt(raw, 10);
                  if (!Number.isNaN(num)) {
                    setExecutionSettings({ maxMartingale: String(Math.max(1, num)) });
                  }
                }}
                disabled={isMonitoringDex}
              />
           </div>
           <div className="space-y-1.5">
              <Label className="text-[9px] font-bold uppercase text-amber-400">Max Mtg Action</Label>
              <div className="grid grid-cols-2 gap-1.5 h-10 p-1 rounded-md border border-amber-500/30 bg-background">
                <button
                  type="button"
                  disabled={isMonitoringDex}
                  onClick={() => setExecutionSettings({ maxMartingaleAction: 'reset' })}
                  className={cn(
                    "rounded text-[10px] font-black uppercase tracking-wider transition-colors",
                    (executionSettings.maxMartingaleAction ?? 'reset') === 'reset'
                      ? "bg-primary text-primary-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground hover:bg-white/5",
                    isMonitoringDex && "opacity-50 cursor-not-allowed"
                  )}
                >
                  Reset
                </button>
                <button
                  type="button"
                  disabled={isMonitoringDex}
                  onClick={() => setExecutionSettings({ maxMartingaleAction: 'stop' })}
                  className={cn(
                    "rounded text-[10px] font-black uppercase tracking-wider transition-colors",
                    executionSettings.maxMartingaleAction === 'stop'
                      ? "bg-red-500 text-white shadow-sm"
                      : "text-muted-foreground hover:text-foreground hover:bg-white/5",
                    isMonitoringDex && "opacity-50 cursor-not-allowed"
                  )}
                >
                  Stop
                </button>
              </div>
           </div>
        </div>

        {/* Step 2: Auto Martingale Toggle */}
        <div className="space-y-4 border-t border-white/5 pt-4">
           <div className="flex items-center justify-between gap-2 flex-wrap">
             <Label className="text-[10px] font-black uppercase text-accent flex items-center gap-1.5 tracking-wider">
               <ShieldAlert className="w-3.5 h-3.5" /> Auto Martingale Protocol
             </Label>
             <div className="flex items-center gap-2 flex-wrap justify-end">
               {dexContracts.map((item) => {
                 const key = `${selectedSymbol}_${getContractYieldKey(item.type, item.barrier)}`;
                 const checklistEntry = payoutChecklist[key];
                 const isFixed = Boolean(checklistEntry?.fixed || (checklistEntry?.verified && (checklistEntry?.verifiedTradesCount || 0) >= 2));
                 const isVerified = Boolean(checklistEntry?.verified);
                 const isLive = isVerified || contractYields[key] !== undefined;
                 const ratio = getContractYield(item.type, item.barrier);
                 return (
                   <span
                     key={item.label}
                     className={cn(
                       "text-[9px] font-code font-bold px-2 py-0.5 rounded bg-white/5 border flex items-center gap-1",
                       isFixed ? "border-green-500/50 text-green-400" : isVerified ? "border-green-500/35 text-green-400" : "border-white/10 text-green-400"
                     )}
                     title={
                       isFixed && checklistEntry
                         ? `Fixed Contract Payout (${checklistEntry.verifiedTradesCount}/2 trades): $${checklistEntry.lastStake.toFixed(2)} → +$${checklistEntry.lastSettlementProfit.toFixed(2)}`
                         : isVerified && checklistEntry
                           ? `Captured Deriv contract (${checklistEntry.verifiedTradesCount}/2): $${checklistEntry.lastStake.toFixed(2)} → +$${checklistEntry.lastSettlementProfit.toFixed(2)}`
                           : isLive
                             ? 'Live Deriv contract quote'
                             : 'Calibrated standard contract payout'
                     }
                   >
                     <Percent className="w-2.5 h-2.5" />
                     {item.label}: {(ratio * 100).toFixed(2)}%
                   </span>
                 );
               })}
             </div>
           </div>
           <div className="p-3 bg-white/5 rounded-xl border border-white/10 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col">
                  <span className="text-[10px] font-bold uppercase text-foreground">Enable Dynamic Payout Recovery</span>
                  <p className="text-[8px] text-muted-foreground uppercase italic leading-none mt-1">
                    Uses selected contract payout (%) to calculate the exact stake that recovers losses on a win
                  </p>
                </div>
                <Switch 
                  checked={executionSettings.isAutoMartingaleEnabled} 
                  onCheckedChange={(val) => setExecutionSettings({ isAutoMartingaleEnabled: val, ...(val ? { isRatioRecoveryEnabled: false } : {}) })}
                  disabled={isMonitoringDex}
                />
              </div>

              {executionSettings.isAutoMartingaleEnabled && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-2.5 rounded-lg bg-background/80 border border-white/5 text-[9px] font-code animate-in slide-in-from-top-2 duration-200">
                  <div>
                    <span className="text-muted-foreground uppercase block">Contract</span>
                    <span className="font-black text-foreground">{activeContract.label}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground uppercase block">Payout</span>
                    <span className="font-black text-green-400">{(activePayoutRatio * 100).toFixed(1)}%</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground uppercase block">Accum. Loss</span>
                    <span className={cn("font-black", activeAccumLoss > 0 ? "text-red-400" : "text-muted-foreground")}>
                      ${activeAccumLoss.toFixed(2)}{currentMartingaleLevel > 0 ? ` (${currentMartingaleLevel}L)` : ''}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground uppercase block">
                      {activeAccumLoss > 0 ? 'Recovery Stake' : 'Next Stake'}
                    </span>
                    <span className="font-black text-primary">
                      ${nextAutoMtgStake.toFixed(2)}
                    </span>
                    {activeAccumLoss === 0 && (
                      <span className="text-[8px] text-muted-foreground block leading-tight">
                        After 1L: ${firstRecoveryStake.toFixed(2)}
                      </span>
                    )}
                  </div>
                </div>
              )}
           </div>
        </div>

        <RatioRecoveryControl disabled={isMonitoringDex} contractMode="dex" />

        {/* Step 2.5: Hunter Protocol */}
        <div className="space-y-4 border-t border-white/5 pt-4">
           <div className="flex items-center justify-between gap-2 flex-wrap">
             <Label className="text-[10px] font-black uppercase text-primary flex items-center gap-1.5 tracking-wider">
               <HunterIcon className="w-3.5 h-3.5" /> Hunter Protocol
             </Label>
             {isHunterEnabled && isMonitoringDex && (
               <div className="flex items-center gap-1.5">
                 <span className={cn(
                   "text-[9px] font-code font-black px-2 py-0.5 rounded border tabular-nums",
                   isHunterActive
                     ? "bg-amber-500/15 border-amber-500/40 text-amber-400"
                     : "bg-primary/15 border-primary/30 text-primary"
                 )}>
                   {isHunterActive ? 'ACTIVE ON LOSS' : 'ARMED · SIGNAL WAIT'}
                 </span>
                 {executionSettings.isHunterCountEnabled && (
                   <span className="text-[9px] font-code font-black px-2 py-0.5 rounded bg-primary/15 border border-primary/30 text-primary tabular-nums">
                     STRIKES: {dexHunterCount}/{Math.max(1, parseInt(executionSettings.hunterCount || '3', 10) || 3)}
                   </span>
                 )}
               </div>
             )}
           </div>
           <div className="p-4 bg-white/5 rounded-2xl border border-white/10 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col">
                  <span className="text-[10px] font-bold uppercase text-foreground">Enable Hunter Recovery</span>
                  <p className="text-[8px] text-muted-foreground uppercase italic leading-none mt-1">
                    Waits for a signal first. Kickstarts continuous tick trading only on a loss and pauses immediately on a win
                  </p>
                </div>
                <Switch
                  checked={isHunterEnabled}
                  onCheckedChange={setIsHunterEnabled}
                  disabled={isMonitoringDex}
                />
              </div>

              {isHunterEnabled && (
                <div className="space-y-3 pt-3 border-t border-white/5 animate-in slide-in-from-top-2 duration-300">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex flex-col">
                      <span className="text-[10px] font-bold uppercase text-foreground flex items-center gap-1.5">
                        <Crosshair className="w-3 h-3 text-accent" /> Hunter Count Protocol
                      </span>
                      <p className="text-[8px] text-muted-foreground uppercase italic leading-none mt-1">
                        Pauses Hunter striking after reaching strike limit and waits for the next signal to continue
                      </p>
                    </div>
                    <Switch
                      checked={executionSettings.isHunterCountEnabled || false}
                      onCheckedChange={(val) => setExecutionSettings({ isHunterCountEnabled: val })}
                      disabled={isMonitoringDex}
                    />
                  </div>

                  {executionSettings.isHunterCountEnabled && (
                    <div className="space-y-1.5">
                      <Label className="text-[9px] font-bold uppercase text-muted-foreground">
                        Strike Limit
                      </Label>
                      <Input
                        type="number"
                        min="1"
                        step="1"
                        className="h-11 font-code font-black text-lg bg-background border-primary/20"
                        value={executionSettings.hunterCount ?? ''}
                        onChange={(e) => {
                          const raw = e.target.value;
                          if (raw === '') {
                            setExecutionSettings({ hunterCount: '' });
                            return;
                          }
                          const num = parseInt(raw, 10);
                          if (!Number.isNaN(num)) {
                            setExecutionSettings({ hunterCount: String(Math.max(1, num)) });
                          }
                        }}
                        disabled={isMonitoringDex}
                        placeholder="e.g. 3"
                      />
                    </div>
                  )}
                </div>
              )}
           </div>
        </div>

        {/* Step 3: Virtual Hook Protocol */}
        <div className="space-y-4 border-t border-white/5 pt-4">
           <Label className="text-[10px] font-black uppercase text-accent flex items-center gap-1.5 tracking-wider">
             <Ghost className="w-3.5 h-3.5" /> Virtual Hook Protocol
           </Label>
           <div className="p-4 bg-white/5 rounded-2xl border border-white/10 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex flex-col">
                  <span className="text-[10px] font-bold uppercase text-foreground">Enable Protocol</span>
                  <p className="text-[8px] text-muted-foreground uppercase italic leading-none mt-1">Wait for Virtual losses before trading Real</p>
                </div>
                <Switch 
                  checked={executionSettings.isLossHookEnabled} 
                  onCheckedChange={(val) => setExecutionSettings({
                    isLossHookEnabled: val,
                    ...(val ? { isVirtualShiftsEnabled: false } : {})
                  })}
                  disabled={isMonitoringDex}
                />
              </div>
              
              {executionSettings.isLossHookEnabled && (
                <div className="space-y-2 animate-in slide-in-from-top-2 duration-300">
                  <Label className="text-[9px] font-bold uppercase text-muted-foreground flex items-center gap-1.5">
                    Consecutive Virtual Losses
                  </Label>
                  <Input 
                    type="number" 
                    min="1"
                    className="h-11 font-code font-black text-lg bg-background border-primary/20" 
                    value={executionSettings.lossHook} 
                    onChange={(e) => setExecutionSettings({ lossHook: e.target.value })} 
                    disabled={isMonitoringDex}
                    placeholder="e.g. 3"
                  />
                  <p className="text-[7px] text-muted-foreground uppercase italic leading-tight">
                    System will switch to REAL after {executionSettings.lossHook} virtual losses. Returns to Virtual on REAL win.
                  </p>
                </div>
              )}
           </div>
        </div>

        {/* Step 3.5: Virtual Shifts Protocol */}
        <div className="space-y-4 border-t border-white/5 pt-4">
           <Label className="text-[10px] font-black uppercase text-primary flex items-center gap-1.5 tracking-wider">
             <ArrowLeftRight className="w-3.5 h-3.5" /> Virtual Shifts
           </Label>
           <div className="p-4 bg-white/5 rounded-2xl border border-white/10 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex flex-col">
                  <span className="text-[10px] font-bold uppercase text-foreground">Enable Virtual Shifts</span>
                  <p className="text-[8px] text-muted-foreground uppercase italic leading-none mt-1">Shift to Virtual after consecutive real losses; return on virtual win</p>
                </div>
                <Switch 
                  checked={executionSettings.isVirtualShiftsEnabled ?? false} 
                  onCheckedChange={(val) => setExecutionSettings({
                    isVirtualShiftsEnabled: val,
                    ...(val ? { isLossHookEnabled: false } : {})
                  })}
                  disabled={isMonitoringDex}
                />
              </div>

              {executionSettings.isVirtualShiftsEnabled && (
                <div className="space-y-2 animate-in slide-in-from-top-2 duration-300">
                  <Label className="text-[9px] font-bold uppercase text-muted-foreground flex items-center gap-1.5">
                    Consecutive Real Losses Before Shift
                  </Label>
                  <Input 
                    type="number" 
                    min="1"
                    className="h-11 font-code font-black text-lg bg-background border-primary/20" 
                    value={executionSettings.virtualShifts ?? '2'} 
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (raw === '') {
                        setExecutionSettings({ virtualShifts: '' });
                        return;
                      }
                      const num = parseInt(raw, 10);
                      if (!Number.isNaN(num)) {
                        setExecutionSettings({ virtualShifts: String(Math.max(1, num)) });
                      }
                    }} 
                    disabled={isMonitoringDex}
                    placeholder="e.g. 2"
                  />
                  <p className="text-[7px] text-muted-foreground uppercase italic leading-tight">
                    After {Math.max(1, parseInt(executionSettings.virtualShifts || '2', 10) || 2)} consecutive real losses, system shifts to virtual (no martingale) until 1 virtual win, then resumes real account at the paused martingale level.
                  </p>
                </div>
              )}
           </div>
        </div>

        {/* Step 4: Protocol Mode Selection */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-8 pt-4 border-t border-white/5">
           <div className="space-y-4">
              <Label className="text-[10px] font-black uppercase text-primary flex items-center gap-1.5 tracking-wider">
                <Layers className="w-3.5 h-3.5" /> Discovery Protocol
              </Label>
              <Select 
                value={strategyParams.dexAnalysisMode} 
                onValueChange={(val: any) => setStrategyParams({ dexAnalysisMode: val })}
                disabled={isAnalyzingDex || isMonitoringDex}
              >
                <SelectTrigger className="h-12 bg-background border-white/10 font-bold">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="even_odd">
                    <div className="flex items-center gap-2">
                      <Hash className="w-3.5 h-3.5 text-primary" /> EVEN / ODD GAPS
                    </div>
                  </SelectItem>
                  <SelectItem value="over_under">
                    <div className="flex items-center gap-2">
                      <TrendingUp className="w-3.5 h-3.5 text-accent" /> OVER / UNDER GAPS
                    </div>
                  </SelectItem>
                </SelectContent>
              </Select>
           </div>

           <div className="space-y-4">
              <Label className="text-[10px] font-black uppercase text-accent flex items-center gap-1.5 tracking-wider">
                <History className="w-3.5 h-3.5" /> Tick Sample Size
              </Label>
              <div className="space-y-1.5">
                 <Label className="text-[9px] font-bold uppercase text-muted-foreground">Historical Window</Label>
                 <Input 
                   type="number" 
                   min="100"
                   max="10000"
                   className="h-12 font-code font-black text-lg bg-background border-white/10" 
                   value={strategyParams.dexTickCount || '1000'} 
                   onChange={(e) => setStrategyParams({ dexTickCount: e.target.value })} 
                   disabled={isAnalyzingDex || isMonitoringDex}
                 />
              </div>
           </div>
        </div>

        {/* Step 5: Depth & Barrier Logic */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-8 pt-4 border-t border-white/5">
           <div className="space-y-4">
              <Label className="text-[10px] font-black uppercase text-primary flex items-center gap-1.5 tracking-wider">
                <Microscope className="w-3.5 h-3.5" /> Pattern Depth Range
              </Label>
              <div className="grid grid-cols-2 gap-4">
                 <div className="space-y-1.5">
                    <Label className="text-[9px] font-bold uppercase text-muted-foreground">Min Length</Label>
                    <Input 
                      type="number" min="2" max="7"
                      className="h-12 font-code font-black bg-background border-white/10" 
                      value={strategyParams.dexPatternMinLen || '2'} 
                      onChange={(e) => setStrategyParams({ dexPatternMinLen: e.target.value })} 
                      disabled={isMonitoringDex}
                    />
                 </div>
                 <div className="space-y-1.5">
                    <Label className="text-[9px] font-bold uppercase text-muted-foreground">Max Length</Label>
                    <Input 
                      type="number" min="3" max="8"
                      className="h-12 font-code font-black bg-background border-white/10" 
                      value={strategyParams.dexPatternMaxLen || '4'} 
                      onChange={(e) => setStrategyParams({ dexPatternMaxLen: e.target.value })} 
                      disabled={isMonitoringDex}
                    />
                 </div>
              </div>
           </div>

           {strategyParams.dexAnalysisMode === 'over_under' && (() => {
             const parsedDexBarrier = parseInt(strategyParams.dexBarrier ?? '4', 10);
             const overBarrierVal = Number.isNaN(parsedDexBarrier) ? 4 : Math.max(0, Math.min(8, parsedDexBarrier));
             const underBarrierVal = 9 - overBarrierVal;
             return (
               <div className="space-y-4">
                  <Label className="text-[10px] font-black uppercase text-accent flex items-center gap-1.5 tracking-wider">
                    <HunterIcon className="w-3.5 h-3.5" /> Neural Analysis Barrier
                  </Label>
                  <div className="space-y-1.5">
                     <Label className="text-[9px] font-bold uppercase text-muted-foreground">Target Digit Barrier</Label>
                     <Input 
                       type="number" min="0" max="8"
                       className="h-12 font-code font-black text-lg bg-background border-accent/20" 
                       value={strategyParams.dexBarrier ?? '4'} 
                       onChange={(e) => {
                         const raw = e.target.value;
                         if (raw === '') {
                           setStrategyParams({ dexBarrier: '' });
                           return;
                         }
                         const num = parseInt(raw, 10);
                         if (!Number.isNaN(num)) {
                           setStrategyParams({ dexBarrier: String(Math.max(0, Math.min(8, num))) });
                         }
                       }} 
                       disabled={isAnalyzingDex || isMonitoringDex}
                     />
                     <p className="text-[8px] text-muted-foreground uppercase italic leading-tight">
                       Hunting for Over {overBarrierVal} vs Under {underBarrierVal}
                     </p>
                  </div>
               </div>
             );
           })()}
        </div>

        {/* Step 6: Multi-Play Authorization */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Button 
            className={cn(
              "w-full h-16 text-md font-black uppercase tracking-[0.1em] transition-all bg-secondary hover:bg-secondary/80 border border-white/5",
              isAnalyzingDex && "opacity-50 cursor-not-allowed"
            )} 
            onClick={handleRunDiscovery}
            disabled={isAnalyzingDex || isMonitoringDex}
          >
            {isAnalyzingDex ? <><Loader2 className="w-5 h-5 mr-3 animate-spin" /> DISCOVERING...</> : <><Microscope className="w-5 h-5 mr-3" /> ANALYZE PATTERNS</>}
          </Button>

          <Button 
            className={cn(
              "w-full h-16 text-md font-black uppercase tracking-[0.1em] transition-all",
              isMonitoringDex ? "bg-red-500 hover:bg-red-600 shadow-lg shadow-red-900/20" : "bg-primary hover:bg-primary/90 shadow-lg shadow-primary/20",
              !hasPatterns && !isMonitoringDex && "opacity-50 grayscale cursor-not-allowed"
            )} 
            onClick={() => setIsMonitoringDex(!isMonitoringDex)}
            disabled={!hasPatterns && !isMonitoringDex}
          >
            {isMonitoringDex ? <><Square className="w-5 h-5 mr-3" /> STOP AUTO-TRADE</> : <><Play className="w-5 h-5 mr-3" /> START AUTO-TRADE</>}
          </Button>
        </div>

        {/* Neural Monitoring Status */}
        {isMonitoringDex && (
          <div className="p-4 rounded-xl border-2 border-dashed border-primary/20 bg-background flex flex-col items-center justify-center gap-3 animate-in fade-in slide-in-from-bottom-2">
            <div className="flex items-center justify-between w-full border-b border-white/5 pb-2 mb-1">
               <span className="text-[10px] font-black text-primary uppercase flex items-center gap-1.5">
                  <Zap className="w-4 h-4 animate-pulse" /> Neural Cycle Watch
               </span>
               <span className={cn(
                 "text-[9px] font-black px-2 py-0.5 rounded-full border",
                 protocolStatus.message?.includes('VIRTUAL') ? "bg-orange-500/20 border-orange-500/30 text-orange-400" : "bg-green-500/20 border-green-500/30 text-green-400"
               )}>
                 {protocolStatus.message}
               </span>
            </div>
            <div className="flex items-center gap-2 px-3 py-1 bg-white/5 rounded-full border border-white/10">
               <span className="text-[9px] font-black text-muted-foreground uppercase">HUNTING:</span>
               {isHunterEnabled && isHunterActive ? (
                 <span className="text-xs font-code font-black text-amber-400 tracking-wider uppercase">
                   CONTINUOUS LOSS RECOVERY
                   {executionSettings.isHunterCountEnabled
                     ? ` · ${dexHunterCount}/${Math.max(1, parseInt(executionSettings.hunterCount || '3', 10) || 3)} STRIKES`
                     : ''}
                 </span>
               ) : (
                 <span className="text-xs font-code font-black text-primary tracking-[0.2em]">
                   "{historicalAnalysis?.discoveredPatterns[0]?.sequence}"
                   {isHunterEnabled ? ' (HUNTER ARMED)' : ''}
                 </span>
               )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
