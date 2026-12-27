import {rupees} from './fees.js';

export function paperScorecard(s){
  const groups=new Map();
  for (const t of s.trades){
    const labels=[t.executionRuleVersion||t.strategyVersion,t.entryLane||'unknown',t.researchCohort||'unknown',t.feeSchedule?.id||'legacy-bps'];
    const k=JSON.stringify(labels);
    const group=groups.get(k)||{rule:labels[0],lane:labels[1],research:labels[2],fees:labels[3],
      closed:0,wins:0,indexPairs:0,excessSum:0,gross:0,cost:0,net:0,turnover:0,overruns:0,excessLoss:0,largest:0};
    if(Number.isFinite(t.excessReturnPct)){group.indexPairs++;group.excessSum+=t.excessReturnPct;}
    group.closed++;group.wins+=Number(t.realizedNetPnl>0);
    group.gross+=t.realizedPnl;group.net+=t.realizedNetPnl;group.cost+=t.entryCost+t.exitCost;
    group.turnover+=t.investedAmount+rupees(t.exitPrice*t.shares);
    const over=Math.max(0,-t.realizedNetPnl-t.modeledInitialRisk);
    group.overruns+=Number(over>0);group.excessLoss+=over;
    group.largest=Math.max(group.largest,t.realizedNetPnl);
    groups.set(k,group);
  }
  const cohorts=Array.from(groups.values(),g=>{
    for(const k of ['gross','net','cost','excessLoss','turnover'])g[k]=rupees(g[k]);
    const {excessSum,...rest}=g;
    return {...rest,meanExcessVsNiftyPct:g.indexPairs?rupees(excessSum/g.indexPairs):null,withoutBestWinner:rupees(g.net-g.largest),netExtra10bpEachSide:rupees(g.net-.001*g.turnover)};
  });
  return {version:1,mode:'experimental-paper-only',asOf:s.updatedAt,sessions:Object.keys(s.days).length,
    closed:s.trades.length,open:s.positions.length,latestFeeds:s.lastCheck?.feedStatus??null,cohorts,
    note:'Descriptive closed trades only. Estimate incremental research value with paired forward trials.'};
}
