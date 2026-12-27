// Versioned paper experiment, deliberately separate from the archived executed-trade model.
// No broker order APIs. A single JSON state holds cash, positions and closed trades atomically.
import { quoteFreshness, benchmarkObservation } from './_upstox-market-data.js';
import { rankByDiscoveryScore,median,normalizeWeights } from './_discovery-score.js';
import { ema,rsi,atrPct } from './_indicators.js';
import { liveSimulationEntry } from './_entry-research.js';
import {setupExitPolicy} from '../research/setup-exits.js';
import {assessTradingSetups} from '../research/trading-setups.js';
import {reconcileAccount} from './_paper-account.js';
import {reviewPosition} from './_paper-exit.js';
import {previousSession} from './_market-calendar.js';
import {paperEntryAllocation as allocate} from '../research/sizing.js';
import {SIM_CONFIG,LEGACY_SIM_CONFIG} from '../research/paper-policy.js';
import {entryMarketContext,assessPaperEntry,researchCohort} from '../research/entry-quality.js';
import {captureEntryEvidence} from '../research/entry-evidence.js';
import {candleIntegrity} from '../research/candle-integrity.js';
import {decisionEvidence} from '../research/decision-evidence.js';
export {SIM_CONFIG,LEGACY_SIM_CONFIG};
const round = n => Math.round(n * 100) / 100;
const ymd = d => new Date(d.getTime() + 19800000).toISOString().slice(0, 10);
const freshQuote = (q, member, at) => q?.symbol === member.symbol && q?.instrumentKey === member.instrumentKey
  && quoteFreshness(q, { nowMs: at.getTime(),futureToleranceMs:0 }).fresh;
export function emptySimulation() {
  return { version: 1, strategyVersion: SIM_CONFIG.version, mode: 'experimental-paper-only', cash: 0,
    contributions: 0, positions: [], trades: [], days: {}, lastSlots: {}, dailyCache: {}, suggestions: [] };
}
export function validateSimulation(s,{shadow=false}={}) {
  if (!s || s.version !== 1 || ![SIM_CONFIG.version,LEGACY_SIM_CONFIG.version,...(shadow?['fixed-shadow-v1']:[])].includes(s.strategyVersion) || s.mode !== 'experimental-paper-only'
    || !Number.isFinite(s.cash) || s.cash < 0 || !Number.isFinite(s.contributions) || s.contributions < 0
    || !Array.isArray(s.positions) || !Array.isArray(s.trades) || !s.days || !s.lastSlots || !s.dailyCache
    || !Array.isArray(s.suggestions)) throw new Error('Invalid simulation ledger; refusing to overwrite');
  if (s.positions.some(p => !Number.isInteger(p.shares) || p.shares < 1 || !(p.entryPrice > 0) || !(p.initialStopPrice > 0)
    || (p.strategyVersion===SIM_CONFIG.version && p.shares!==1)
    || !p.id || !p.instrumentKey || !p.symbol || !p.date || !(p.investedAmount > 0)
    || !Number.isFinite(p.modeledInitialRisk) || !Number.isFinite(p.entryCost))) throw new Error('Invalid paper position');
  if(new Set([...s.positions,...s.trades].map(p=>p.id)).size!==s.positions.length+s.trades.length)throw new Error('Duplicate simulation ledger identity');
  if(new Set(s.positions.map(p=>p.ticker)).size!==s.positions.length)throw new Error('Duplicate open paper ticker');
  reconcileAccount(s);
  return s;
}

// Shared with historical research: sizing/risk/funding must not drift between models.
export function paperEntryAllocation(args) {
  return allocate({config:SIM_CONFIG,...args});
}
export function dailyReference(candles, date) {
  const earlier=(candles||[]).filter(r=>String(r?.[0]).slice(0,10)<date);
  const quality=candleIntegrity(earlier,{intervalMs:86400000});
  if(quality.issues.length)return null;
  const rows = quality.rows.map(r => ({date:String(r[0]).slice(0,10),high:r[2],low:r[3],close:r[4],volume:r[5]}))
    .filter(r => r.date < date && Number.isFinite(r.close) && r.close > 0 && Number.isFinite(r.volume) && r.volume >= 0)
    .sort((a,b)=>a.date.localeCompare(b.date));
  const unique = [...new Map(rows.map(r=>[r.date,r])).values()];
  if (unique.length < 21) return null;
  const last = unique.slice(-20);
  return { version:2,contextVersion:1,asOf:date, lastSession:unique.at(-1).date, sessions:unique.length,
    previousClose:unique.at(-1).close,return5Pct:(unique.at(-1).close/unique.at(-6).close-1)*100,
    ema20:ema(unique.map(r=>r.close),20),
    ema50:ema(unique.map(r=>r.close),50),rsi14:rsi(unique.map(r=>r.close)),
    atr14Pct:atrPct(unique.map(r=>r.high),unique.map(r=>r.low),unique.map(r=>r.close)),
    averageVolume:last.reduce((s,r)=>s+r.volume,0)/20,dataQuality:{issues:quality.issues,sessions:unique.length},
    averageTurnoverCr:last.reduce((s,r)=>s+r.close*r.volume,0)/20/1e7 };
}

export function rankSimulationUniverse(members, quotes, {at, surveillance = [], negativeSymbols = [], blocked = [], researchBySymbol = {}, priorVolume, weights} = {}) {
  const reject = [], rows = [], membersBySymbol = new Map(members.map(m=>[m.symbol,m]));
  const excluded = new Set([...surveillance,...negativeSymbols,...blocked]);
  for (const m of members) {
    if (!['mid','small'].includes(m.marketCapBucket) || !m.instrumentKey || excluded.has(m.symbol)) continue;
    const q = quotes[m.instrumentKey];
    if (!freshQuote(q,m,at)) {reject.push({ticker:m.symbol,reasons:['missing or stale instrument quote']});continue;}
    const reasons = [];
    if (!(q.price >= 20)) reasons.push('price below ₹20');
    if (!Number.isFinite(q.spreadBps) || q.spreadBps > SIM_CONFIG.maxSpreadBps || !(q.askPrice >= q.bidPrice) || !(q.bidPrice > 0)) reasons.push('missing or wide bid/ask spread');
    if (!(q.upperCircuit > q.price && q.lowerCircuit < q.price)) reasons.push('official circuit bands unavailable or reached');
    else if (q.price >= q.upperCircuit*0.995 || q.price <= q.lowerCircuit*1.005) reasons.push('too close to official circuit');
    if (!(q.previousClose > 0) || !(q.dayHigh > q.dayLow) || !(q.volume > 0)) reasons.push('incomplete session data');
    const change = q.previousClose > 0 ? (q.price/q.previousClose-1)*100 : null;
    if (change == null || change <= 0 || change >= 8) reasons.push('weak or overextended session move');
    if (reasons.length) { reject.push({ticker:m.symbol,reasons});continue; }
    rows.push({symbol:m.symbol,pChange:change,lastPrice:q.price,dayHigh:q.dayHigh,dayLow:q.dayLow,totalTradedVolume:q.volume});
  }
  const sectors = new Map();
  // Include declining peers too; selecting only positive candidates would fabricate sector strength.
  for(const member of members){const q=quotes[member.instrumentKey];if(!freshQuote(q,member,at)||!(q.previousClose>0))continue;
    const a=sectors.get(member.sector)||[];a.push((q.price/q.previousClose-1)*100);sectors.set(member.sector,a);}
  const medianPChange=median([...sectors.values()].flat());
  const start=Date.parse(ymd(at)+'T09:15:00+05:30');
  const fraction=t=>(t-start)/(375*60000);
  const prior=Date.parse(priorVolume?.at);
  const priorUsable=prior>start&&prior<+at&&+at-prior<=15*60000;
  const ranked=rankByDiscoveryScore(rows,r=>{
    const peers=sectors.get(membersBySymbol.get(r.symbol).sector)||[];
    const prevVolume=priorUsable?priorVolume.values?.[r.symbol]:null;
    return {medianPChange,prevVolume,prevFrac:fraction(prior),curFrac:fraction(at),
      omitAcceleration:!prevVolume||prevVolume>r.totalTradedVolume,sectorScore:peers.length>=3?Math.min(100,50+peers.reduce((s,n)=>s+n,0)/peers.length*10):50,
      hasCatalyst:researchBySymbol[r.symbol]?.verified===true};
  },normalizeWeights(weights));
  return {ranked,rejected:reject};
}

export function transitionSimulation(input, market, {at, action='risk', config=SIM_CONFIG} = {}) {
  const validation={shadow:config.version==='fixed-shadow-v1'&&config.fundingMode==='fixed-shadow'};
  validateSimulation(input,validation);
  const s=structuredClone(input),date=ymd(at),slot=Math.floor(at.getTime()/300000)*300000;
  if (!['risk','scan','research'].includes(action)) throw new Error('Invalid simulation action');
  const retry=action!=='research'&&slot===s.lastSlots[action] && s.unresolved?.length>0;
  if (!retry && slot <= (s.lastSlots[action] || 0)) return {state:s,status:'duplicate',changed:false};
  // Decisions older than a committed observation must never execute backwards in time.
  if (at.getTime() < (Date.parse(s.updatedAt)||0)) return {state:s,status:'out_of_order',changed:false};
  s.strategyVersion=config.version;s.fundingMode=config.fundingMode??'fixed-daily';
  if(action==='research'){
    const blocked=new Set(s.positions.map(p=>p.ticker));
    s.suggestions=(market.candidates||[]).filter(c=>!blocked.has(c.symbol)).map(c=>({
      ticker:c.symbol,fullName:c.name,sector:c.sector,discoveryScore:null,price:null,observedAt:null,
      research:market.researchBySymbol?.[c.symbol]??null,status:market.researchBySymbol?.[c.symbol]?.negative?'not-qualified':'watch',
      reasons:[market.researchBySymbol?.[c.symbol]?.negative
        ?'verified negative event: excluded from entries'
        :'premarket research only; awaiting fresh market data and a completed breakout']}));
    s.lastSlots.research=slot;s.updatedAt=at.toISOString();s.config=config;
    s.lastCheck={at:s.updatedAt,action,bought:null,checked:[],feedStatus:market.feedStatus};
    recordEvent(s,input,market,at,action,config);
    validateSimulation(s,validation);
    return {state:s,status:'researched',changed:true,bought:null,checked:[]};
  }
  if (!s.days[date]) {
    const deposit=config.fundingMode==='fixed-shadow'?(s.contributions?0:config.initialCash):config.dailyInvestment??0;
    s.days[date]={contribution:deposit,invested:0,buys:[],exits:[]};
    s.cash=round(s.cash+deposit);s.contributions=round(s.contributions+deposit);
  }
  const day=s.days[date],checked=[],exits=[];
  const negatives=new Set(market.negativeSymbols||[]);
  for(const p of s.positions){
    if(retry&&!s.unresolved.includes(p.id))continue;
    const {trade,credit,...check}=reviewPosition(p,market.quotes[p.instrumentKey],{
      at,date,negative:negatives.has(p.ticker),config,trades:s.trades});
    if(market.quoteError&&check.status==='unusable_price'&&!market.quotes[p.instrumentKey])check.reason=market.quoteError;
    checked.push(check);
    if(!trade)continue;
    const index=benchmarkObservation(market.quotes['NSE_INDEX|Nifty 50'],{nowMs:+at});
    if(trade.entryIndex?.fresh&&index.fresh&&Date.parse(index.observedAt)<=+at){
      trade.exitIndex=index;
      trade.niftyReturnPct=round(100*(index.price/trade.entryIndex.price-1));
      trade.excessReturnPct=round(100*trade.realizedNetPnl/trade.investedAmount-trade.niftyReturnPct);
    }
    const shortfall=Math.max(0,-round(s.cash+credit));
    if(shortfall&&config.fundingMode==='fixed-shadow')throw Error('Shadow account insolvent');
    if(shortfall){
      day.contribution=round(day.contribution+shortfall);
      s.contributions=round(s.contributions+shortfall);
    }
    s.trades.push(trade);s.cash=round(s.cash+credit+shortfall);
    day.exits.push(p.ticker);exits.push(p.id);
  }
  s.unresolved=s.positions.filter(p=>checked.some(r=>r.ticker===p.ticker&&r.status==='unusable_price')).map(p=>p.id);
  s.positions=s.positions.filter(p=>!exits.includes(p.id));
  let bought=null;
  if(action==='scan'&&!retry){
    s.suggestions=(market.candidates||[]).map(c=>({ticker:c.symbol,fullName:c.name,sector:c.sector,
      discoveryScore:c.discoveryScore??null,price:market.quotes[c.instrumentKey]?.price??null,
      observedAt:market.quotes[c.instrumentKey]?.lastTradeAt??null,
      sessionChangePct:market.quotes[c.instrumentKey]?.previousClose>0
        ?round((market.quotes[c.instrumentKey].price/market.quotes[c.instrumentKey].previousClose-1)*100):null,
      research:market.researchBySymbol?.[c.symbol]??null,reasons:[],status:'watch'}));
    const blocked=new Set([...s.positions.map(p=>p.ticker),...day.buys,...day.exits]);
    const benchmark=market.quotes['NSE_INDEX|Nifty 50'];
    const benchmarkState=benchmarkObservation(benchmark,{nowMs:at.getTime()});
    const benchmarkFresh=benchmarkState.fresh,benchChange=benchmarkState.changePct;
    // Exactly once per scan. Missing/declining index history pauses entries only;
    // the exit-first loop above remains independent of all entry research.
    const entryMarket=config.entryMode?entryMarketContext(market.benchmarkCandles,benchmark,{now:at}):null;
    market.discovery={...(market.discovery||{}),benchmark:benchmarkState,entryMarket};
    s.pendingEntries=Object.fromEntries(Object.entries(s.pendingEntries||{}).filter(([symbol,p])=>
      !blocked.has(symbol)&&Date.parse(p.signalAt)<=at.getTime()&&at.getTime()-Date.parse(p.signalAt)<=15*60000));
    for(const c of market.candidates||[]){
      const row=s.suggestions.find(r=>r.ticker===c.symbol),reasons=row.reasons;
      const q=market.quotes[c.instrumentKey],reference=market.references?.[c.symbol];
      // Never call the buy detector for a name already owned/traded this session.
      if(blocked.has(c.symbol)){reasons.push('held or traded today');continue;}
      const setupReview=config.setupMode&&freshQuote(q,c,at)?assessTradingSetups({candles:market.candles?.[c.symbol]||[],
        quote:q,reference,marketContext:entryMarket,research:row.research,now:at,allowedTypes:config.allowedSetupTypes,
        fillPrice:q.askPrice*(1+config.entrySlippageBps/10000)}):null;
      const assessment=config.setupMode?(setupReview?.assessment??{status:'blocked',reasons:['no qualifying setup lane'],
        metrics:setupReview?.lanes[0]?.assessment.metrics??{},dataQuality:setupReview?.lanes[0]?.assessment.dataQuality,
        setup:{status:'no_setup',reason:'all setup lanes await confirmation'}}):config.entryMode&&freshQuote(q,c,at)?assessPaperEntry({candles:market.candles?.[c.symbol]||[],
        quote:q,reference,marketContext:entryMarket,now:at,mode:config.entryMode,
        fillPrice:q.askPrice*(1+config.entrySlippageBps/10000)}):null;
      const setup=assessment?.setup??(freshQuote(q,c,at)?liveSimulationEntry(market.candles?.[c.symbol]||[],q,{now:at,regime:'neutral'}):null);
      row.entryAssessment=assessment;row.researchCohort=researchCohort(row.research,at);row.setupReview=setupReview;
      row.decisionEvidence=decisionEvidence({quote:q,reference,setup,assessment,marketContext:entryMarket,benchmark,at,
        slippageBps:config.entrySlippageBps,requireMomentum:!!config.entryMode,
        requireAtr:config.setupMode&&config.exitMode==='setup-volatility',safetyReady:market.safetyReady});
      row.historyErrors=market.historyErrors?.[c.symbol]||[];
      if(assessment?.pendingSignalAt)s.pendingEntries[c.symbol]={symbol:c.symbol,signalAt:assessment.pendingSignalAt,discoveryScore:c.discoveryScore??null};
      row.entryDiagnostics=setup?{status:setup.status,reason:setup.reason??null,version:setup.setupVersion??null}:null;
      if(setup?.status==='setup')row.setup=setup;
      if(config.maxBuysPerDay!=null&&day.buys.length>=config.maxBuysPerDay)reasons.push('daily new-position cap');
      if(config.maxOpenPositions!=null&&s.positions.length>=config.maxOpenPositions)reasons.push('open-position exposure cap');
      if(s.unresolved.length)reasons.push('existing positions require a usable price');
      if(config.requirePriorSession&&(!reference?.lastSession||reference.lastSession!==previousSession(date)))
        reasons.push('missing previous exchange session');
      if(config.requireDepth&&(!Number.isSafeInteger(q?.askQuantity)||!Number.isSafeInteger(q?.bidQuantity)||q.askQuantity<1||q.bidQuantity<1))reasons.push('executable depth missing');
      if(!market.safetyReady)reasons.push('current surveillance/event safety context unavailable');
      if(!benchmarkFresh||benchChange==null)reasons.push('benchmark price unavailable');
      else if(benchChange < -1)reasons.push('benchmark down more than 1%: experimental risk-off');
      if(!freshQuote(q,c,at))reasons.push('missing or stale execution quote');
      else if(!Number.isFinite(q.spreadBps)||q.spreadBps>config.maxSpreadBps||!(q.askPrice>=q.bidPrice)||!(q.bidPrice>0))reasons.push('missing or wide execution spread');
      if(negatives.has(c.symbol))reasons.push('verified negative catalyst');
      if(!reference || reference.asOf!==date || reference.averageTurnoverCr<config.minimumAverageTurnoverCr)reasons.push('20-session average turnover below ₹10Cr or missing');
      if(!Number.isFinite(reference?.ema20))reasons.push('20-session EMA unavailable');
      else if(q?.price<=reference.ema20)reasons.push('below 20-session EMA');
      if(benchChange!=null&&q?.previousClose>0&&(q.price/q.previousClose-1)*100<=benchChange)reasons.push('not outperforming Nifty');
      if(config.sectorLimit!==false&&s.positions.some(p=>p.sector===c.sector))reasons.push('sector already represented');
      if(config.entryMode)reasons.push(...(assessment?.reasons||['entry momentum evidence unavailable']));
      reasons.push(...row.historyErrors);
      if(!row.decisionEvidence.readiness.ready)reasons.push('decision evidence incomplete: '+[
        ...row.decisionEvidence.readiness.missingRequired,...row.decisionEvidence.readiness.invalidInputs].join(', '));
      if(setup?.status!=='setup')reasons.push(setup?.reason||'no usable completed breakout evidence');
      if(reasons.length)continue;
      if(!(q.upperCircuit>q.price && q.lowerCircuit<q.price) || q.price>=q.upperCircuit*0.995 || q.price<=q.lowerCircuit*1.005){reasons.push('official circuit limit unavailable or too close at execution');continue;}
      const fill=q.askPrice*(1+config.entrySlippageBps/10000),stop=setup.supportLevel*0.999;
      const stopPct=(1-stop/fill)*100;
      if(stopPct<config.minStopPct||stopPct>config.maxStopPct){reasons.push('structure stop outside experimental 0.5–3% band');continue;}
      let exitPolicy=null;
      if(config.setupMode){
        try{exitPolicy=setupExitPolicy(setup.setupType,{mode:config.exitMode??'baseline',entryPrice:fill,initialStopPrice:stop,
          atr14Pct:reference?.atr14Pct,costBps:config.feeSchedule?0:config.costBpsPerSide*2});}
        catch{reasons.push('required frozen setup exit inputs unavailable');continue;}
      }
      if(bought){row.status='not-selected';reasons.push('another qualifying entry selected this scan; reconsider next scan');continue;}
      const allocation=paperEntryAllocation({fill,stop,positions:s.positions,cash:s.cash,day,config,depth:q.askQuantity??Infinity});
      if(!allocation.shares){reasons.push(allocation.reason);continue;}
      const {shares,invested,entryCost,contribution}=allocation;
      const p={id:`${date}|${c.symbol}|${config.version}`,ticker:c.symbol,symbol:c.symbol,instrumentKey:c.instrumentKey,
        fullName:c.name,sector:c.sector,date,addedAt:q.lastTradeAt,strategyVersion:config.version,
        entryLane:setup.setupType??'experimental-consolidation',setupType:setup.setupType??null,exitPolicy,
        feeSchedule:config.feeSchedule,requireDepth:config.requireDepth,exitSlippageBps:config.exitSlippageBps,
        entryPrice:fill,shares,investedAmount:invested,entryCost,initialStopPrice:stop,initialStopPct:stopPct,
        modeledInitialRisk:allocation.modeledInitialRisk,peakPrice:fill,currentPrice:q.price,lastObservedAt:q.lastTradeAt,lastPriceUpdate:q.lastTradeAt,
        summary:assessment?`Completed ${setup.confirmationType} entry; recent stock/Nifty momentum, prior-session structure and executable-price extension checked.`:setup.setupVersion==='opening-consolidation-v1'
          ?'Completed opening-range breakout with at least 2x recent-bar volume; above VWAP and EMA20, positive relative strength.'
          :'Confirmed completed 30-minute consolidation breakout, volume expansion, above session VWAP and 20-session EMA; positive relative strength.',
        setup,setupReview,entryAssessment:assessment,entryMarket,researchCohort:row.researchCohort,decisionEvidence:row.decisionEvidence,
        discoveryScore:c.discoveryScore??null,research:market.researchBySymbol?.[c.symbol]??null,executionRuleVersion:config.executionRuleVersion,
        entryIndex:benchmarkState,quoteTimestamp:q.lastTradeAt,paperTrading:true,expectedEdge:null};
      s.contributions=round(s.contributions+contribution);day.contribution=round(day.contribution+contribution);
      s.positions.push(p);s.cash=round(s.cash+contribution-invested-entryCost);day.invested=round(day.invested+invested+entryCost);day.buys.push(c.symbol);
      blocked.add(c.symbol);
      delete s.pendingEntries[c.symbol];
      row.status='simulated-buy';row.setup=setup;row.reasons=['confirmed setup; simulated fill recorded'];bought=c.symbol;
    }
    for(const row of s.suggestions){if(row.status==='watch')row.status=row.reasons.length?'not-qualified':'not-selected';}
    s.discovery=market.discovery||null;
    if(market.volumes)s.priorVolume=market.volumes;
    const history=s.scanHistory?.date===date?s.scanHistory:{date,scans:[],candidates:{}};
    for(const row of s.suggestions){
      if(!Number.isFinite(row.price)||!row.observedAt)continue;
      const h=history.candidates[row.ticker]||{ticker:row.ticker,fullName:row.fullName,sector:row.sector,
        firstSeenAt:row.observedAt,firstPrice:row.price,observations:[]};
      h.lastSeenAt=row.observedAt;h.lastPrice=row.price;h.discoveryScore=row.discoveryScore;h.reasons=row.reasons;
      h.observations=[...h.observations,{at:row.observedAt,price:row.price,score:row.discoveryScore,setup:row.entryDiagnostics?.status??'not-evaluated',
        entryStatus:row.entryAssessment?.status??null,researchCohort:row.researchCohort??null,
        selectedSetup:row.setupReview?.selectedType??null,
        setupStates:row.setupReview?.lanes.map(l=>({type:l.type,status:l.status,missing:l.missingConfirmation}))??null}].slice(-36);
      history.candidates[row.ticker]=h;
    }
    history.scans=[...history.scans,{at:at.toISOString(),bought,shortlisted:s.suggestions.length,
      benchmarkFresh:benchmarkState.fresh}].slice(-90);
    s.scanHistory=history;

  }
  s.lastSlots[action]=slot;s.updatedAt=at.toISOString();s.config=config;
  recordEvent(s,input,market,at,action,config);
  s.lastCheck={at:s.updatedAt,action,bought,checked,feedStatus:market.feedStatus,
    entryPause:market.entryPause??(s.unresolved.length?'unresolved holding price':null),
    researchStatus:market.researchUnavailable?'unavailable':'loaded'};
  validateSimulation(s,validation);
  return {state:s,status:checked.some(r=>r.status==='unusable_price'||r.warning)?'partial':'processed',changed:true,bought,checked};
}

// A Git commit is the atomic event envelope. The next commit replaces only
// the latest frame. Historical frames remain in Git without bloating state.
function recordEvent(s,input,market,at,action,config) {
  if(config.offlineStudy){delete s.entryEvidence;return;}
  const evidence=captureEntryEvidence(market,at);
  s.entryEvidence={...evidence,action,priorAt:input.updatedAt??null,
    sequence:(input.entryEvidence?.sequence??0)+1,rule:config.executionRuleVersion};
}
