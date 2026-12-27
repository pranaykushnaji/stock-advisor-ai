import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {croreAmount,filingURL,normalizeFilings,filingQueue,eventMemory,classifyFilings} from '../api/_filing-research.js';
import {filingExcerpt} from '../scripts/filing-excerpts.js';
import {morningResearch} from '../api/_paper-morning.js';
import {savedResearchContext} from '../api/_paper-research-context.js';
import {RELEASE_SIM_CONFIG as config} from '../research/paper-policy.js';
import {sideFees,settlement,breakEvenBid,rupees} from '../research/fees.js';
import {paperEntryAllocation} from '../research/sizing.js';
import {paperScorecard} from '../research/paper-scorecard.js';
import {createOutcomes} from '../research/forward-outcomes.js';
import {investmentHistory,renderInvestments} from '../desk/investment-history.js';
import {validateSimulation} from '../api/_paper-simulation.js';
import {signalRows,completeForward} from '../api/backtest.js';
import {previousSession} from '../api/_market-calendar.js';
import {watchdogPlan} from '../scripts/cron-watchdog.js';

const date='2026-12-28',now=Date.parse(date+'T08:05:00+05:30');
const cutoff=Date.parse('2026-12-24T15:30:00+05:30');
const url='https://nsearchives.nseindia.com/corporate/sample.pdf';
const members=['MID','SMALL'].map(symbol=>({symbol,marketCapBucket:symbol.toLowerCase(),instrumentKey:'NSE_EQ|'+symbol}));
const announcement={symbol:'MID',seq_id:123,desc:'Government order of Rs 45 crore',
  an_dt:'27-Dec-2026 14:00:00',attchmntFile:url};
const eligible=new Set(['MID','SMALL','HELD']);
const rows=normalizeFilings([announcement,{...announcement,symbol:'HELD',desc:'Investigation',seq_id:124}],{now,cutoff,eligible});
const classify=async symbol=>({direction:symbol==='HELD'?'bearish':'bullish',
  catalyst_type:symbol==='HELD'?'investigation':'government order',confidence:93,impact_score:9,
  evidence_article_ids:[1],order_value:'Rs 45 crore',guidance:'made up',supporting_quote:symbol==='HELD'?'Investigation':'Government order'});

test('previous trading session spans Christmas and weekend and retains filings beyond global 500',()=>{
  assert.equal(previousSession(date),'2026-12-24');
  const list=[...Array(520).fill({...announcement,symbol:'INELIGIBLE'}),announcement,announcement,
    {...announcement,seq_id:2,an_dt:'24-Dec-2026 15:29:59'},
    {...announcement,seq_id:3,an_dt:'28-Dec-2026 08:06:00'}];
  assert.equal(normalizeFilings(list,{now,cutoff,eligible}).length,1);
  const q=filingQueue({members,held:['HELD'],surveillance:['HELD'],date,now,announcements:rows});
  assert.deepEqual(q.map(([symbol])=>symbol),['HELD','MID']);
  assert.equal(filingQueue({members,surveillance:['MID'],date,now,announcements:rows}).length,0);
  assert.ok(watchdogPlan([],new Date('2027-12-15T06:00:00Z')).issues.some(i=>i.includes('calendar')));
});
test('official excerpts are bounded, redirect-free and limited to valid source links',async()=>{
  for(const u of [url.replace('https','http'),url.replace('.com/','.com.invalid/'),'https://user@www.nseindia.com/test',null]){
    assert.equal(filingURL(u),null);assert.equal(await filingExcerpt(u,()=>assert.fail()),null);
  }
  let calls=0;
  const result=await filingExcerpt(url,async(_,opts)=>{
    calls++;assert.equal(opts.redirect,'error');return new Response('fake PDF',{headers:{'Content-Length':'4100000'}});
  });
  assert.equal(calls,1);assert.equal(result,null);
});
test('morning feed joins registry without price snapshot, retains held negatives and verifies disclosed values',async()=>{
  const snap={fetchedAt:new Date(now-60000).toISOString(),diag:{announcements:true,surveillance:true},
    data:{announcements:rows,surveillance:[]}};
  let saved;
  const deps={env:{GROQ_API_KEY:'mock'},now:()=>new Date(now),registry:async()=>({members,fetchedAt:snap.fetchedAt}),
    read:async path=>path.includes('snapshot')?snap:{positions:[{ticker:'HELD'}]},classify,
    save:async build=>{saved=build(null);return true;}};
  const result=await morningResearch(deps);
  assert.equal(result.ordersExecuted,0);assert.equal(result.coverage.attempted,2);
  assert.deepEqual(result.watchlist,['MID']);assert.equal(saved.events.length,2);
  const context=savedResearchContext({watchlist:saved},new Date(now+300000),[...members,{...members[0],symbol:'HELD'}]);
  assert.deepEqual(context.negativeSymbols,['HELD']);
  const event=context.researchBySymbol.MID;
  assert.equal(event.verified,true);assert.equal(event.terms.amount,'Rs 45 crore');
  assert.equal(event.evidence[0].url,url);assert.equal(event.terms.guidance,null);
  assert.equal(event.classifiedAt,new Date(now).toISOString());
  snap.diag.announcements=false;
  await assert.rejects(morningResearch(deps),/unavailable/);
});
test('classifier never promotes unlinked results and distinguishes outages from no evidence',async()=>{
  const q=filingQueue({members,announcements:[{...rows[0],url:null}],date,now});
  const options={classify,now:()=>now,key:'mock'};
  const missing=await classifyFilings(q,options);
  assert.equal(missing.missingLink,1);assert.deepEqual(missing.events,[]);
  assert.equal((await classifyFilings(q,{...options,key:null})).attempted,0);
  assert.equal((await classifyFilings(q,{...options,classify:async()=>null})).unavailable,1);
  assert.equal((await classifyFilings(q,{...options,classify:async()=>({})})).events.length,0);
});
test('event memory does not inherit a ticker timestamp or revive expired evidence',()=>{
  const first={eventId:'a',symbol:'MID',eventPublishedAt:now-3600000};
  const next={...first,eventId:'b',eventPublishedAt:now-1000};
  const m=eventMemory({events:[first]},[next,{...next,eventId:'future',eventPublishedAt:now+1}],now);
  assert.equal(m.events.length,2);assert.equal(m.events[1].firstSeenMs,next.eventPublishedAt);
  assert.equal(eventMemory(m,[],now+73*3600000).events.length,0);
});
test('delivery reserves, intraday repricing and DP once per instrument on a sale day',()=>{
  const p={shares:1,investedAmount:1000,entryCost:sideFees(1000,'buy').total,
    date:'2026-12-24',feeSchedule:config.feeSchedule,instrumentKey:'key'};
  const first=settlement(p,1020,date,[],config);
  assert.equal(first.fees.sell.dp,20);assert.equal(first.fees.sell.brokerage,20);
  assert.equal(first.entryCost,24.79);
  const prior={...first,exitDate:date,instrumentKey:'key'};
  assert.equal(settlement(p,1020,date,[prior],config).fees.sell.dp,0);
  assert.equal(settlement({...p,instrumentKey:'different'},1020,date,[prior],config).fees.sell.dp,20);
  const intra=settlement(p,1020,p.date,[],config);
  assert.equal(intra.fees.sell.dp,0);assert.equal(intra.fees.buy.brokerage,1);
  assert.ok(intra.entryCost<first.entryCost);assert.ok(breakEvenBid(p,false)>breakEvenBid(p,true));
});
test('release admits over ₹20,000 in session purchases and still enforces depth and risk limits',()=>{
  const day={invested:0};let cash=0;
  for(let i=0;i<15;i++){
    const order=paperEntryAllocation({fill:1500,stop:1485,config,cash,day,positions:[],depth:1});
    assert.equal(order.shares,1);assert.ok(order.modeledInitialRisk<=100);
    day.invested=rupees(day.invested+order.invested+order.entryCost);
    cash=rupees(cash+order.contribution-order.invested-order.entryCost+1499);
  }
  assert.ok(day.invested>22500);
  for(const [depth,positions] of [[0,[]],[5,[{modeledInitialRisk:499}]]])
    assert.equal(paperEntryAllocation({fill:1500,stop:1485,config,cash,day,positions,depth}).shares,0);
});
test('daily purchase and exit attribution, inactive sessions and recycled paper cash',()=>{
  const a={id:'a',ticker:'A',date:'2026-12-22',investedAmount:15000,realizedNetPnl:-3.25,exitDate:'2026-12-24'};
  const b={id:'b',ticker:'B',date:'2026-12-24',investedAmount:12000,currentPrice:13000};
  const s={days:{'2026-12-22':{contribution:15025},'2026-12-23':{contribution:0},'2026-12-24':{contribution:0}},
    contributions:15025,positions:[b],trades:[a,{...a,synthetic:true}]};
  const h=investmentHistory(s);
  assert.deepEqual(h.map(r=>[r.investment,r.net]),[[15000,0],[0,0],[12000,-3.25]]);
  assert.equal(h[2].cumulativeInvestment,27000);assert.equal(h[2].cumulativeNet,-3.25);
  assert.match(renderInvestments(s,{money:String,e:String}),/No daily investment cap/);
  assert.equal(investmentHistory({...s,trades:[a,a]}),null);
  assert.equal(investmentHistory({...s,trades:[{...a,exitDate:'2026-02-31'}]}),null);
});
test('saved ledger reconciles to daily investment and scorecard totals including historical rounding',()=>{
  const s=validateSimulation(JSON.parse(readFileSync('data/paper-simulation.json')));
  const h=investmentHistory(s).at(-1),report=paperScorecard(s);
  assert.equal(h.cumulativeNet,rupees(s.trades.reduce((sum,t)=>sum+t.realizedNetPnl,0)));
  assert.equal(h.cumulativeNet,rupees(report.cohorts.reduce((sum,t)=>sum+t.net,0)));
  assert.equal(h.cumulativeInvestment,rupees([...s.trades,...s.positions].reduce((sum,p)=>sum+p.investedAmount,0)));
});
test('signal population ignores forward availability and rejects incomplete or misaligned horizons',()=>{
  const past=Array.from({length:25},(_,i)=>({date:'2026-12-'+String(i+1).padStart(2,'0'),close:20}));
  const future=[26,27].map(d=>({date:'2026-12-'+d,open:100,close:102,high:104,low:95}));
  const both=signalRows([{base:'A',rows:past},{base:'B',rows:[...past,...future]}],past.at(-1).date);
  assert.equal(both.length,2);assert.deepEqual(both[0].rows,both[1].rows);
  const row={_entryDate:past.at(-1).date,_forward:future};
  assert.equal(completeForward(row,2,future).length,2);
  assert.deepEqual(completeForward(row,3,future),[]);
  assert.deepEqual(completeForward({...row,_forward:future.slice(1)},1,future),[]);
  assert.deepEqual(completeForward(row,1,null),[]);
});
test('same-slot cohort labels match both sides and never substitute missing overnight bids',()=>{
  const log=[],outcomes=createOutcomes(r=>log.push(r));
  const candidates=members.map(m=>({...m,discoveryScore:60}));
  const state={lastCheck:{bought:'MID'},suggestions:[]};
  function scan(day,valid=true){
    const at=new Date(day+'T10:30:00+05:30');
    const quotes=Object.fromEntries(candidates.map(c=>[c.instrumentKey,{...c,price:102,previousClose:100,
      askPrice:102.2,bidPrice:102,bidQuantity:valid?5:0,askQuantity:10,lastTradeAt:at.toISOString(),responseAt:at.toISOString()}]));
    outcomes.scan({candidates,quotes,references:{},candles:{},researchBySymbol:{}},state,at);
  }
  scan('2026-12-24');assert.equal(log.length,0);scan(date);
  assert.equal(log.length,2);assert.equal(outcomes.summary().pairs.length,1);assert.equal(outcomes.summary().pairs[0].excessPct,0);
  scan('2026-12-29',false);assert.equal(log[2].nextNetPct,null);assert.equal(outcomes.summary().censored,2);
});
test('order size requires comparable quoted units in the same filing and results need an estimate',async()=>{
  assert.equal(croreAmount('INR 1,250 lakhs'),12.5);
  for(const token of ['500',null,'₹ 3-5 crore','USD 40 crore'])assert.equal(croreAmount(token),null);
  const q=filingQueue({members,date,now,announcements:[{...rows[0],excerpt:'Annual sales Rs 900 crore'}]});
  const opts={key:'mock',now:()=>now,classify:async s=>({...await classify(s),annual_sales:'Rs 900 crore'})};
  const e=(await classifyFilings(q,opts)).events[0];
  assert.equal(e.terms.orderPctOfSales,5);
  const result=await classifyFilings(q,{...opts,classify:async s=>({...await classify(s),catalyst_type:'Earnings beat'})});
  assert.equal(result.unsupported,1);assert.deepEqual(result.events,[]);
});
test('paper analytics reads the active ledger, avoids legacy tuning and reports write failures',async()=>{
  const {default:analytics}=await import('../api/analytics.js');
  const {createHash}=await import('node:crypto');
  const saved=globalThis.fetch,env=process.env;
  const ledger=readFileSync('data/paper-simulation.json');
  const sha=createHash('sha1').update('blob '+ledger.length+'\0').update(ledger).digest('hex');
  let writes=0,successful=true;
  try{
    process.env={...env,PAPER_SIMULATION_ENABLED:'true',GITHUB_TOKEN:'test',CRON_SECRET:'test'};
    globalThis.fetch=async(url,options={})=>{
      if(url.includes('paper-simulation.json'))return Response.json({type:'file',size:ledger.length,sha,encoding:'none',content:''});
      if(url.endsWith('/git/blobs/'+sha))return new Response(ledger);
      assert.ok(url.endsWith('/paper-scorecard.json'));
      if(options.method!=='PUT')return new Response('',{status:404});
      const score=JSON.parse(Buffer.from(JSON.parse(options.body).content,'base64').toString());
      assert.equal(score.closed,JSON.parse(ledger).trades.length);
      writes++;return new Response('',{status:successful?200:409});
    };
    const req={headers:{authorization:'Bearer test'}},res={status(n){this.code=n;return this;},json(x){this.body=x;}};
    await analytics(req,res);assert.equal(res.code,200);assert.equal(writes,1);
    successful=false;await analytics(req,res);assert.equal(res.code,502);assert.equal(writes,4);
  }finally{globalThis.fetch=saved;process.env=env;}
});
test('attachment aliases and NSE relative paths preserve links without accepting external destinations',()=>{
  const link=extra=>normalizeFilings([{...announcement,attchmntFile:null,...extra}],{now,cutoff,eligible})[0].url;
  assert.equal(link({attachmentURL:url}),url);
  assert.equal(link({attchmnt:'/corporate/sample.pdf'}),url);
  assert.equal(link({attchmntFile:'junk',fileUrl:url}),url);
  assert.equal(link({attachmentURL:'//outside.example/corporate/sample.pdf'}),null);
  assert.equal(link({attachmentURL:'/corporate/../test.pdf'}),null);
});
test('official NSE .in archive URLs survive normalization while lookalike hosts are rejected',()=>{
  const archive='https://nsearchives.nseindia.in/corporate/sample.pdf';
  const [row]=normalizeFilings([{...announcement,attchmntFile:archive}],{now,cutoff,eligible});
  assert.equal(row.url,archive);
  assert.equal(filingURL(archive.replace('.in/','.in.example/')),null);
  assert.equal(filingURL(archive.replace('https:','http:')),null);
  assert.equal(filingURL(archive.replace('.in/','.in:8080/')),null);
});

test('numbered evidence must come from the cited filing and a valid source passage',async()=>{
  const queue=filingQueue({members,announcements:[rows[0],{...rows[0],filingId:'other',subject:'Second government order'}],date,now});
  const run=id=>classifyFilings(queue,{key:'test',now:()=>now,classify:async(symbol,articles)=>{
    assert.equal(articles[0].passages[0].text,announcement.desc);
    return {...await classify(symbol),supporting_passage_id:id,supporting_quote:'untrusted generated text'};
  }});
  assert.equal((await run('1-1')).events[0].terms.evidenceQuote,announcement.desc);
  for(const id of ['1-50','2-1','0-1','__proto__',{}])assert.equal((await run(id)).unsupported,1);
});

test('a cited tax demand cannot be classified as a new government contract',async()=>{
  const queue=filingQueue({members,announcements:[{...rows[0],subject:'Tax demand and penalty under government order'}],date,now});
  const result=await classifyFilings(queue,{key:'test',now:()=>now,classify:async symbol=>({
    ...await classify(symbol),supporting_passage_id:'1-1'})});
  assert.equal(result.unsupported,1);assert.equal(result.events.length,0);
});
