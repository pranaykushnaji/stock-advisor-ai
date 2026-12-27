import {previousSession,nowIST} from '../api/_market-calendar.js';
import {quoteFreshness,benchmarkObservation} from '../api/_upstox-market-data.js';
import {median} from '../api/_discovery-score.js';
import {sideFees,rupees} from './fees.js';
import {RELEASE_SIM_CONFIG as policy} from './paper-policy.js';

const indexKey='NSE_INDEX|Nifty 50';
const mean=a=>a.length?a.reduce((s,n)=>s+n,0)/a.length:null;
const fresh=(q,key,at)=>q?.instrumentKey===key&&quoteFreshness(q,{nowMs:+at,futureToleranceMs:0}).fresh;
const nifty=(frame,at)=>{
  const q=frame.quotes[indexKey];
  return benchmarkObservation(q,{nowMs:+at}).fresh&&Date.parse(q.responseAt)<=+at?q.price:null;
};
const pct=(a,b)=>a>0&&b>0?100*(b/a-1):null;

// One-session labels, aligned by exchange day and five-minute slot. Features
// are frozen before consulting a future bid. Missing depth is never imputed.
export function createOutcomes(emit=()=>{}){
  const slots=new Map(),history=new Map(),pairs=[];
  let rows=0,censored=0;
  function settle(batch,frame,at){
    const index=pct(batch.index,nifty(frame,at));
    const results=batch.features.map(f=>{
      const q=frame.quotes[f.key];
      const executable=f.ask&&fresh(q,f.key,at)&&q.symbol===f.symbol&&q.bidPrice>0&&q.bidQuantity>=1;
      if(!executable)return {...f,nextNetPct:null};
      const paid=rupees(f.ask*(1+policy.entrySlippageBps/10000));
      const sale=rupees(q.bidPrice*(1-policy.exitSlippageBps/10000));
      const cost=sideFees(paid,'buy').total+sideFees(sale,'sell').total;
      return {...f,nextNetPct:100*rupees(sale-paid-cost)/paid};
    });
    for(const r of results){
      rows++;if(r.nextNetPct===null)censored++;
      emit({...r,outcomeAt:at.toISOString(),niftyPct:index});
    }
    const picked=results.find(r=>r.selected),peers=results.filter(r=>!r.selected&&r.primary);
    if(picked?.nextNetPct!=null&&peers.length&&peers.every(r=>r.nextNetPct!=null)){
      const peer=mean(peers.map(r=>r.nextNetPct));
      pairs.push({at:picked.at,symbol:picked.symbol,selectedNetPct:picked.nextNetPct,
        peerNetPct:peer,excessPct:picked.nextNetPct-peer,niftyGrossPct:index});
    }
  }
  function scan(frame,state,at){
    const date=nowIST(at).ymd,slot=Math.floor(+at%86400000/300000);
    const prior=previousSession(date);
    for(const [k,b] of slots)if(!prior||b.date<prior){censored+=b.features.length;slots.delete(k);}
    const old=slots.get(slot);
    if(old?.date===date)return;
    if(old?.date===prior)settle(old,frame,at);
    slots.delete(slot);
    const sector=new Map();
    for(const member of frame.members||[]){
      const q=frame.quotes[member.instrumentKey];
      if(!fresh(q,member.instrumentKey,at)||!(q.previousClose>0))continue;
      const values=sector.get(member.sector)||[];
      values.push(pct(q.previousClose,q.price));sector.set(member.sector,values);
    }
    const candidates=new Map([...(frame.priceOnly||[]),...frame.candidates].map(c=>[c.symbol,c]));
    const features=[];
    for(const c of candidates.values()){
      const key=c.instrumentKey,q=frame.quotes[key],ref=frame.references[c.symbol],research=frame.researchBySymbol[c.symbol];
      const observed=fresh(q,key,at)&&q.symbol===c.symbol;
      const values=history.get(key+'|'+slot)||[];
      const baseline=values.length>=5?median(values):null;
      const change=observed?pct(q.previousClose,q.price):null;
      const sectorMean=mean(sector.get(c.sector)||[]);
      const first=(frame.candles[c.symbol]||[]).find(row=>Date.parse(row[0])===Date.parse(date+'T09:15:00+05:30'));
      const suggestion=state.suggestions.find(r=>r.ticker===c.symbol);
      features.push({at:at.toISOString(),key,symbol:c.symbol,sector:c.sector,
        primary:frame.candidates.some(m=>m.symbol===c.symbol),selected:state.lastCheck.bought===c.symbol,
        reasons:suggestion?.reasons??[],score:c.discoveryScore,change,atr14Pct:ref?.atr14Pct??null,
        gapPct:pct(ref?.previousClose,first?.[1]),relativeToSector:change!=null&&sectorMean!=null?change-sectorMean:null,
        sameSlotVolumeRatio:observed&&baseline>0?q.volume/baseline:null,
        event:research?.verified?research.eventId??research.type:null,terms:research?.terms??null,
        ask:observed&&q.askQuantity>=1&&q.askPrice>=q.bidPrice&&q.bidPrice>0?q.askPrice:null});
    }
    if(features.length)slots.set(slot,{date,features,index:nifty(frame,at)});
    for(const [key,q] of Object.entries(frame.quotes)){
      if(!fresh(q,key,at)||!(q.volume>0))continue;
      const k=key+'|'+slot;
      history.set(k,[...(history.get(k)||[]),q.volume].slice(-20));
    }
  }
  return {scan,summary:()=>({rows,censored,pending:[...slots.values()].reduce((n,b)=>n+b.features.length,0),
    pairs,meanPeerExcessPct:mean(pairs.map(p=>p.excessPct))})};
}
