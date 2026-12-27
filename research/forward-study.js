// Offline paper trials. Recompute each account independently from the same
// observation stream. Never use future quotes to replace missing books.
import {isDeepStrictEqual} from 'node:util';
import {emptySimulation,transitionSimulation,validateSimulation} from '../api/_paper-simulation.js';
import {readEntryEvidence} from './entry-evidence.js';
import {RELEASE_SIM_CONFIG as release} from './paper-policy.js';
import {paperScorecard} from './paper-scorecard.js';
import {rupees} from './fees.js';
import {nowIST} from '../api/_market-calendar.js';
import {createOutcomes} from './forward-outcomes.js';

export function verifyEvent(before,after){
  const event=after.entryEvidence,frame=readEntryEvidence(event);
  if(!frame||!event.action||event.at!==after.updatedAt||event.rule!==after.config?.executionRuleVersion||
    event.priorAt!==(before.updatedAt??null)||event.sequence!==(before.entryEvidence?.sequence??0)+1)
    throw Error('Missing or discontinuous paper evidence at '+after.updatedAt);
  const result=transitionSimulation(before,structuredClone(frame),{
    action:event.action,at:new Date(event.at),config:after.config});
  if(!result.changed)throw Error('Non-executable event at '+event.at);
  if(event.action==='scan')Object.assign(result.state.dailyCache,frame.references);
  const expected=JSON.parse(JSON.stringify(result.state)),saved=JSON.parse(JSON.stringify(after));
  // Compare structured data, ignoring JSON field order and the envelope itself.
  delete expected.entryEvidence;delete saved.entryEvidence;
  for(const key of new Set([...Object.keys(expected),...Object.keys(saved)])){
    if(!isDeepStrictEqual(expected[key],saved[key]))throw Error('Replay mismatch in '+key+' at '+event.at);
  }
  validateSimulation(after);
  return frame;
}

export function studyConfigs(initialCash=20000){
  if(!(initialCash>0&&Number.isSafeInteger(initialCash)))throw Error('Positive whole-rupee shadow balance required');
  const fixed={version:'fixed-shadow-v1',fundingMode:'fixed-shadow',initialCash,sectorLimit:true};
  const variants={
    reference:{},
    priorFeeAssumption:{feeSchedule:undefined,stopBufferBps:0},
    priceOnly:{},
    compression:{allowedSetupTypes:['compression-breakout']},
    pullback:{allowedSetupTypes:['trend-pullback']},
    nextSession:{nextSessionExit:true},
    fixedOneShare:fixed,
    fixedRisk:{...fixed,sharesPerEntry:null}
  };
  return Object.fromEntries(Object.entries(variants).map(([name,changes])=>[name,{
    ...release,...changes,offlineStudy:true,executionRuleVersion:release.executionRuleVersion+'/'+name}]));
}

function dayMark(state){
  const exposure=rupees(state.positions.reduce((sum,p)=>sum+p.currentPrice*p.shares,0));
  const turnover=state.trades.reduce((sum,t)=>sum+t.investedAmount+t.exitPrice*t.shares,0)
    +state.positions.reduce((sum,p)=>sum+p.investedAmount,0);
  return {cash:state.cash,contributions:state.contributions,exposure,equity:rupees(state.cash+exposure),
    turnover:rupees(turnover),unresolved:state.unresolved?.length||0};
}
function curve(marks){
  let prev=null,peak=0,drawdown=0,peakPnl=0,maxLoss=0;
  const days=[];
  for(const [date,mark] of marks){
    const capital=(prev?.equity??0)+mark.contributions-(prev?.contributions??0);
    const pnl=rupees(mark.equity-capital),total=rupees(mark.equity-mark.contributions);
    peak=Math.max(peak,mark.equity);
    peakPnl=Math.max(peakPnl,total);
    maxLoss=Math.max(maxLoss,peakPnl-total);
    if(peak)drawdown=Math.max(drawdown,1-mark.equity/peak);
    days.push({date,...mark,pnl,returnPct:capital?rupees(100*pnl/capital):null,
      traded:rupees(mark.turnover-(prev?.turnover??0)),total,extra10bpNet:rupees(total-.001*mark.turnover)});
    prev=mark;
  }
  return {days,drawdownRupees:rupees(maxLoss),fixedCapitalDrawdownPct:rupees(100*drawdown)};
}

export function createStudy({initialCash=20000,onOutcome}={}){
  const outcomes=createOutcomes(onOutcome);
  const arms=Object.entries(studyConfigs(initialCash)).map(([name,config])=>({
    name,config,state:emptySimulation(),marks:new Map(),partial:0,missed:0
  }));
  let count=0;
  function observe(before,after){
    const frame=verifyEvent(before,after);
    const {action,at:stamp}=after.entryEvidence,at=new Date(stamp),date=nowIST(at).ymd;
    if(after.entryEvidence.rule!==release.executionRuleVersion)throw Error('Unregistered execution version');
    count++;
    for(const arm of arms){
      const market={...frame};
      if(arm.name==='priceOnly'){
        market.researchBySymbol={};
        if(action==='scan'&&frame.candidates.length&&!frame.priceOnly)throw Error('Price-only shortlist missing');
        market.candidates=frame.priceOnly??[];
      }
      const result=transitionSimulation(arm.state,market,{at,action,config:arm.config});
      arm.state=result.state;
      if(result.status==='partial')arm.partial++;
      if(action==='scan'&&after.lastCheck.bought&&after.lastCheck.bought!==result.bought)arm.missed++;
      if(action!=='research')arm.marks.set(date,dayMark(arm.state));
    }
    if(action==='scan')outcomes.scan(frame,after,at);
  }
  function report(){
    const accounts=Object.fromEntries(arms.map(({name,config,state,partial,missed,marks})=>{
      const metrics=curve(marks);
      if(!config.initialCash){
        delete metrics.fixedCapitalDrawdownPct;
        for(const day of metrics.days)delete day.returnPct;
      }
      return [name,{...paperScorecard(state),...metrics,config,partial,missedReferenceEntries:missed}];
    }));
    const days=accounts.reference.days;
    const paired=days.map((d,i)=>({date:d.date,...Object.fromEntries(Object.entries(accounts).map(([name,a])=>
      [name,rupees(a.days[i].pnl-d.pnl)]))}));
    const eligible=days.length>=60&&Object.values(accounts).every(a=>a.closed>=100);
    const comparisons=Object.fromEntries(Object.entries(accounts).map(([name,arm])=>{
      const differences=paired.map(row=>row[name]);
      const sum=differences.reduce((a,b)=>a+b,0);
      const final=arm.days.at(-1),baseline=days.at(-1);
      return [name,{netDifference:rupees(sum),winningDays:differences.filter(x=>x>0).length,
        adverseDays:differences.filter(x=>x<0).length,
        withoutBestDay:rupees(sum-differences.reduce((a,b)=>Math.max(a,b),0)),
        stressedDifference:final?rupees(final.extra10bpNet-baseline.extra10bpNet):null}];
    }));
    const dates=days.map(d=>d.date),a=Math.floor(dates.length*.6),b=Math.floor(dates.length*.8);
    const split=eligible?{development:dates.slice(0,a-5),validation:dates.slice(a,b-5),holdout:dates.slice(b),
      purgeSessions:5}:null;
    return {mode:'offline-paper-only',ordersExecuted:0,verifiedEvents:count,sessions:days.length,
      status:!count?'waiting for sequenced observations':eligible?'ready for independent review':'collecting evidence',
      automaticPromotion:false,split,accounts,comparisons,pairedDailyPnlVsReference:paired,outcomes:outcomes.summary(),
      limitations:['Fresh start. Saved discovery exclusions and pending names come from the original account.',
        'Risk-only quotes may be absent for alternative holdings. Partial observations are counted.',
        'Daily equity uses the last observed price, including stale marks if unresolved. Exit fees are booked at sale.',
        'Daily returns and percentage drawdowns are reported only on fixed capital. Cash is included.',
        'The checkpoint does not establish a profitable effect. Review date splits and remove outcomes crossing boundaries.']};
  }
  return {observe,report};
}
