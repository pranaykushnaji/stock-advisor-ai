import {NSE_FEES} from './fees.js';
// Public, versioned paper policy. Contains no credentials or network dependencies.
export const LEGACY_SIM_CONFIG = Object.freeze({version:'paper-breakout-v1',dailyInvestment:10000,
  executionRuleVersion:'five-minute-opening-v2',maxPositionInvestment:5000,maxBuysPerDay:3,maxOpenPositions:5,
  modeledRiskPerTrade:100,maxModeledOpenRisk:500,maxSpreadBps:30,minimumAverageTurnoverCr:10,
  minStopPct:0.5,maxStopPct:3,entrySlippageBps:5,exitSlippageBps:5,
  costBpsPerSide:15,noProgressSessions:3,maximumSessions:5});
// Notional paper funding is recorded as capital, never counted as profit.
export const BASELINE_SIM_CONFIG = Object.freeze({...LEGACY_SIM_CONFIG,version:'paper-one-share-v2',
  executionRuleVersion:'five-minute-one-share-v3',sharesPerEntry:1,
  dailyInvestment:null,maxPositionInvestment:null,maxBuysPerDay:null,maxOpenPositions:null,
  sectorLimit:false,fundingMode:'as-needed-paper-capital'});
// Keep the ledger schema and one-share policy compatible; version the execution
// rules separately. Baseline remains available for isolated A/B comparisons.
export const SIM_CONFIG = Object.freeze({...BASELINE_SIM_CONFIG,
  executionRuleVersion:'five-minute-confirmed-v4',entryMode:'adaptive',entryQualityVersion:'intraday-confirmation-v1'});
// Versioned three-setup experiment. Existing positions retain saved protection.
export const MULTI_SETUP_CONFIG=Object.freeze({...SIM_CONFIG,executionRuleVersion:'five-minute-three-setups-v1',
  setupMode:'three-setups-v1',exitMode:'setup-risk'});
// Explicit user-approved release selection. Baselines remain available to research.
export const RELEASE_SIM_CONFIG=Object.freeze({...MULTI_SETUP_CONFIG,
  executionRuleVersion:'five-minute-three-setups-v2',feeSchedule:NSE_FEES,
  pairedStudy:true,requireDepth:true, requirePriorSession:true, stopBufferBps:15,
  discoveryWeights:Object.freeze({closingStrength:24,containedMomentum:14,breadthRelative:20,liquidity:12,sector:14,volAccel:16}),
  dailyInvestment:null, fundingMode:'as-needed-paper-capital'});
