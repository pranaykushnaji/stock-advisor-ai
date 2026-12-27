import { requireCronAuth } from './_cron-auth.js';
import { marketStatus, nowIST, previousSession } from './_market-calendar.js';
import { fetchFullQuotes, fetchIntradayOneMinuteCandles, fetchDailyCandles } from './_upstox-market-data.js';
import { quoteBatches } from '../research/coverage.js';
import {loadLiveRegistry} from './_live-registry.js';
import { rankSimulationUniverse, transitionSimulation, validateSimulation, dailyReference, SIM_CONFIG } from './_paper-simulation.js';
import { savedResearchContext } from './_paper-research-context.js';
import {setupShortlist} from '../research/trading-setups.js';
import {RELEASE_SIM_CONFIG} from '../research/paper-policy.js';
import {createHash} from 'node:crypto';

const FILE='data/paper-simulation.json',REPO='pranaykushnaji/stock-advisor-ai';
export async function readSimulationJson(path,env,fetchImpl=fetch) {
  const api=`https://api.github.com/repos/${REPO}`;
  const signal=AbortSignal.timeout(8000);
  const get=(url,Accept)=>fetchImpl(url,{
    headers:{Authorization:`Bearer ${env.GITHUB_TOKEN}`,Accept},signal,cache:'no-store',redirect:'error'});
  const r=await get(`${api}/contents/${path}?ref=main`,'application/vnd.github.object+json');
  if(!r.ok)throw Error('simulation context unavailable');
  const d=await r.json();
  if(d.type!=='file'||!/^[a-f0-9]{40}$/.test(d.sha)||!Number.isSafeInteger(d.size)||d.size<1)
    throw Error('invalid simulation file metadata');
  let bytes;
  if(d.encoding==='base64'&&d.content){
    bytes=Buffer.from(d.content,'base64');
  }else if(d.encoding==='none'&&d.content===''){
    // Above 1 MB the Contents API supplies metadata only. Fetch the immutable blob,
    // not the moving main-branch URL: the subsequent CAS write must use this exact SHA.
    const blob=await get(`${api}/git/blobs/${d.sha}`,'application/vnd.github.raw+json');
    if(!blob.ok)throw Error('simulation blob unavailable');
    bytes=Buffer.from(await blob.arrayBuffer());
  }else{
    throw Error('unsupported simulation file encoding');
  }
  const sha=createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  if(bytes.length!==d.size||sha!==d.sha)throw Error('simulation file does not match its version');
  return {data:JSON.parse(bytes.toString('utf8')),sha:d.sha};
}
async function writeFile(state,sha,env) {
  const r=await fetch(`https://api.github.com/repos/${REPO}/contents/${FILE}`,{method:'PUT',
    headers:{Authorization:`Bearer ${env.GITHUB_TOKEN}`,Accept:'application/vnd.github+json','Content-Type':'application/json'},
    body:JSON.stringify({branch:'main',sha,message:`Paper simulation ${state.lastCheck.action} ${state.updatedAt} [skip ci]`,
      content:Buffer.from(JSON.stringify(state)).toString('base64')}),signal:AbortSignal.timeout(10000)});
  if(r.status===409||r.status===422)return false;
  if(!r.ok)throw Error('simulation write failed');return true;
}
async function loadSafety(env,at,members) {
  const optional=path=>readSimulationJson(path,env).then(r=>r.data).catch(()=>({}));
  const [snapshot,mem,watchlist,intel]=await Promise.all([optional('data/nse-snapshot.json'),
    optional('data/catalyst-memory.json'),optional('data/premarket-watchlist.json'),optional('data/news-intel.json')]);
  const ms=Date.parse(snapshot.fetchedAt),age=at.getTime()-ms;
  const current=Number.isFinite(ms)&&age>=0&&age<=4*3600000;
  const surveillance=current&&snapshot.diag?.surveillance===true&&Array.isArray(snapshot.data?.surveillance);
  const filings=current&&snapshot.diag?.announcements===true&&Array.isArray(snapshot.data?.announcements);
  const safetyReady=surveillance&&filings;
  const research=savedResearchContext({watchlist,intel,memory:mem},at,members);
  const negativeSymbols=[...research.negativeSymbols];
  // Official-subject risk flags are conservative review exclusions, not an LLM claim
  // that a crime occurred. Full filing interpretation remains a separate research task.
  for(const a of (filings?snapshot.data.announcements:[])){
    if(/fraud|insolvency|bankrupt|order cancellation|default on|sebi.*(penalty|action)|investigation/i.test(a.subject||''))negativeSymbols.push(a.symbol);
  }
  const feedStatus={surveillance,filings,watchlist:watchlist.date===nowIST(at).ymd,
    advisor:Date.parse(intel.generatedAt)<=at.getTime()&&at.getTime()-Date.parse(intel.generatedAt)<=12*3600000,
    morning:watchlist.date===nowIST(at).ymd?watchlist.coverage??null:null};
  return {...research,safetyReady,feedStatus,researchUnavailable:!feedStatus.watchlist||!!feedStatus.morning?.unavailable,surveillance:snapshot.data?.surveillance||[],negativeSymbols};
}

export function createSimulationHandler({env=process.env,now=()=>new Date(),read=path=>readSimulationJson(path,env),
  write=(state,sha)=>writeFile(state,sha,env),quotes=fetchFullQuotes,intraday=fetchIntradayOneMinuteCandles,
  daily=fetchDailyCandles,members=[],registryFetchedAt=null,safety=(at,held)=>loadSafety(env,at,[...members,...held.map(p=>({...p,marketCapBucket:'mid'}))]),config=SIM_CONFIG}={}){
  return async(req,res)=>{
    res.setHeader?.('Cache-Control','no-store');
    if(!requireCronAuth(req,res,{paperWatchdog:true}))return;
    if(req.method!=='POST')return res.status(405).json({error:'POST required'});
    if(env.PAPER_SIMULATION_ENABLED!=='true')return res.status(200).json({status:'disabled',paperTrading:true});
    if(!env.UPSTOX_ACCESS_TOKEN||!env.GITHUB_TOKEN)return res.status(503).json({status:'not_configured'});
    let body=req.body||{};
    try{if(typeof body==='string')body=JSON.parse(body);}catch{return res.status(400).json({error:'invalid JSON'});}
    if(!body||typeof body!=='object'||Array.isArray(body))return res.status(400).json({error:'invalid payload'});
    let at=now();
    let action=req.query?.action||'risk';
    if(!['risk','scan','research'].includes(action))return res.status(400).json({error:'unknown simulation action'});
    try{
      const initial=await read(FILE);validateSimulation(initial.data);
      if(body.mode==='health'){
        if(!members.length)return res.status(503).json({status:'registry_unavailable',paperTrading:true,ordersExecuted:0});
        const sample=members.filter(m=>m.instrumentKey).slice(0,1);
        const q={};
        const checkedMembers=body.testCoverage===true?members.filter(m=>['mid','small'].includes(m.marketCapBucket)&&m.instrumentKey):sample;
        try{
          for(const batch of quoteBatches(checkedMembers))Object.assign(q,await quotes(batch));
        }catch(e){
          const upstreamStatus=/market data HTTP (\d{3})/.exec(e?.message)?.[1]??null;
          return res.status(502).json({status:'quotes_unavailable',upstreamStatus,ordersExecuted:0});
        }
        let candleAccess=null;
        if(body.testCandles===true){
          const date=nowIST(at).ymd,from=new Date(at.getTime()-100*86400000).toISOString().slice(0,10);
          const [h,i]=await Promise.all([daily(sample[0].instrumentKey,from,date),intraday(sample[0].instrumentKey)]);
          candleAccess={historicalDaily:h.length,intradayMinutes:i.length};
        }
        let pipeline;
        if(body.testPipeline===true){
          const context=await safety(at,initial.data.positions);
          const discovery=rankSimulationUniverse(checkedMembers,q,{...context,at:now(),weights:config.discoveryWeights});
          pipeline={feedStatus:context.feedStatus,safetyReady:context.safetyReady,
            eligible:discovery.ranked.length,rejected:discovery.rejected.length,
            timestamped:checkedMembers.filter(m=>q[m.instrumentKey]?.lastTradeAt).length};
        }
        return res.status(200).json({status:'ready',mode:'experimental-paper-only',pipeline,dailyInvestment:config.dailyInvestment,
          fundingMode:config.fundingMode,sharesPerEntry:config.sharesPerEntry,maxBuysPerDay:config.maxBuysPerDay,
          maxOpenPositions:config.maxOpenPositions,sectorLimit:config.sectorLimit,
          entryMode:config.entryMode??'baseline',executionRuleVersion:config.executionRuleVersion,entryQualityVersion:config.entryQualityVersion??null,
          setupMode:config.setupMode??null,exitMode:config.exitMode??'baseline',
          positions:initial.data.positions.length,trades:initial.data.trades.length,
          registryMapped:members.filter(m=>m.instrumentKey).length,quotesRequested:checkedMembers.length,quotesReceived:Object.keys(q).length,candleAccess,
          marketOpen:marketStatus(at).open&&at.getTime()>=Date.parse(`${nowIST(at).ymd}T09:15:00+05:30`)
            &&at.getTime()<Date.parse(`${nowIST(at).ymd}T15:30:00+05:30`),ordersExecuted:0});
      }
      const mkt=marketStatus(at),ist=new Date(at.getTime()+19800000),minute=ist.getUTCHours()*60+ist.getUTCMinutes();
      if(!mkt.open||minute<480||minute>=930)return res.status(200).json({status:'skipped',reason:!mkt.open?mkt.reason:'outside research/market hours',paperTrading:true});
      if(minute<555)action='research';
      else if(action==='research')action='scan';
      const registryAge=at.getTime()-Date.parse(registryFetchedAt);
      const entryPause=action==='scan'&&(!Number.isFinite(registryAge)||registryAge<0||registryAge>7*86400000)?'registry_stale':null;
      // A stale discovery registry blocks NEW entries, never protection of a held position.
      if(entryPause)action='risk';
      const slot=Math.floor(at.getTime()/300000)*300000;
      const retryUnresolved=action!=='research'&&slot===initial.data.lastSlots[action]&&initial.data.unresolved?.length>0;
      if(!retryUnresolved&&slot<=(initial.data.lastSlots[action]||0))return res.status(200).json({
        status:'duplicate',paperTrading:true,entryPause:entryPause??initial.data.lastCheck?.entryPause??null});
      const date=nowIST(at).ymd;
      let market={quotes:{},candidates:[],references:{},candles:{},safetyReady:false,negativeSymbols:[],entryPause};
      // Optional news outages must never suppress price-based protection. Missing
      // mandatory surveillance context blocks new entries, not existing-position exits.
      try{Object.assign(market,await safety(at,initial.data.positions));}catch{market.researchUnavailable=true;}
      if(action==='scan'&&!market.safetyReady)market.entryPause='surveillance or filings unavailable';
      if(action==='research'){
        market.candidates=members.filter(m=>m.instrumentKey&&['mid','small'].includes(m.marketCapBucket)&&market.researchBySymbol?.[m.symbol])
          .sort((a,b)=>Number(market.researchBySymbol[b.symbol].verified)-Number(market.researchBySymbol[a.symbol].verified)).slice(0,12);
        for(let retry=0;retry<4;retry++){
          const current=retry?await read(FILE):initial;
          const result=transitionSimulation(current.data,market,{at:now(),action,config});
          if(!result.changed||await write(result.state,current.sha))return res.status(200).json({status:result.status,
            paperTrading:true,candidates:result.state.suggestions,ordersExecuted:0});
        }
        throw Error('research state conflict');
      }
      // Price risk takes priority over all candidate research; commit exits first.
      const heldKeys=initial.data.positions.filter(p=>!retryUnresolved||initial.data.unresolved.includes(p.id)).map(p=>p.instrumentKey);
      if(heldKeys.length){
        try{market.quotes=await quotes(config.pairedStudy?[...heldKeys,'NSE_INDEX|Nifty 50']:heldKeys);}
        catch{market.quoteError='holding quote provider failed';}
      }
      let first=initial;
      if(action==='scan'&&!retryUnresolved&&heldKeys.length){
        for(let retry=0;retry<4;retry++){
          const result=transitionSimulation(first.data,market,{at:now(),action:'risk',config});
          if(!result.changed||await write(result.state,first.sha)){first=await read(FILE);break;}
          if(retry===3)throw Error('risk state conflict');first=await read(FILE);
        }
      }
      let preparedReferences={};
      if(action==='scan'&&!retryUnresolved){
        const scanMembers=members.filter(m=>['mid','small'].includes(m.marketCapBucket)&&m.instrumentKey);
        for(const batch of quoteBatches(scanMembers))Object.assign(market.quotes,await quotes(batch));
        Object.assign(market.quotes,await quotes(['NSE_INDEX|Nifty 50']));
        const day=first.data.days[date]||{buys:[],exits:[]};
        market.members=scanMembers.map(({symbol,instrumentKey,sector,marketCapBucket})=>({symbol,instrumentKey,sector,marketCapBucket}));
        market.volumes={at:now().toISOString(),values:Object.fromEntries(scanMembers.flatMap(m=>{
          const v=market.quotes[m.instrumentKey]?.volume;
          return v>0?[[m.symbol,v]]:[];
        }))};
        const selectionAt=now();
        const ranking={at:selectionAt,...market,
          weights:config.discoveryWeights,priorVolume:first.data.priorVolume,
          blocked:[...first.data.positions.map(p=>p.ticker),...day.buys,...day.exits]};
        const discovery=rankSimulationUniverse(scanMembers,market.quotes,ranking);
        const bySymbol=new Map(scanMembers.map(m=>[m.symbol,m]));
        // Reserve up to two slots for current morning/news research, but only AFTER
        // it passes the identical quote, circuit and momentum discovery safeguards.
        const priority=discovery.ranked.filter(r=>market.researchBySymbol?.[r.symbol]&&!market.researchBySymbol[r.symbol].negative).slice(0,2);
        const pending=discovery.ranked.filter(r=>{const p=first.data.pendingEntries?.[r.symbol],age=now().getTime()-Date.parse(p?.signalAt);
          return age>=0&&age<=15*60000;}).slice(0,4);
        const shortlist=config.setupMode?setupShortlist(discovery.ranked,{pending:pending.map(r=>r.symbol),research:market.researchBySymbol,at:selectionAt}):
          [...new Map([...pending,...priority,...discovery.ranked].map(r=>[r.symbol,r])).values()].slice(0,8)
            .sort((a,b)=>b.discoveryScore-a.discoveryScore);
        const candidate=r=>({...bySymbol.get(r.symbol),discoveryScore:r.discoveryScore,discoveryParts:r.discoveryParts});
        market.candidates=shortlist.map(candidate);
        // Collect the counterfactual before histories/refresh. It shares all
        // adverse exclusions, but has no positive bonus or reserved AI slots.
        if(config.pairedStudy){
          const neutral=rankSimulationUniverse(scanMembers,market.quotes,{...ranking,researchBySymbol:{}});
          market.priceOnly=setupShortlist(neutral.ranked,{pending:pending.map(r=>r.symbol),at:selectionAt}).map(candidate);
        }
        const observed=[...new Map([...market.candidates,...(market.priceOnly||[])].map(c=>[c.symbol,c])).values()];
        market.discovery={at:now().toISOString(),requested:scanMembers.length,
          quotesReceived:scanMembers.filter(m=>market.quotes[m.instrumentKey]).length,shortlisted:market.candidates.length,
          rejected:discovery.rejected,eligible:discovery.ranked.map(r=>[r.symbol,r.discoveryScore]),source:'Upstox',registryAt:registryFetchedAt};
        const from=new Date(at.getTime()-100*86400000).toISOString().slice(0,10);
        // One extra candle request per scan, reused by every candidate. Never
        // substitute the daily percentage move if short-term index history fails.
        const benchmarkHistory=config.entryMode?intraday('NSE_INDEX|Nifty 50')
          .then(rows=>{market.benchmarkCandles=rows;}).catch(()=>{market.benchmarkCandles=[];}):Promise.resolve();
        await Promise.all([benchmarkHistory,...observed.map(async c=>{
          const cached=first.data.dailyCache[c.symbol];
          const cachedReady=cached?.asOf===date&&(!config.requirePriorSession||cached.lastSession===previousSession(date))&&(!config.entryMode||(cached.version===2&&cached.contextVersion===1));
          const [minutes,history]=await Promise.allSettled([intraday(c.instrumentKey),cachedReady?cached:
            daily(c.instrumentKey,from,date).then(rows=>dailyReference(rows,date))]);
          if(minutes.status==='fulfilled')market.candles[c.symbol]=minutes.value;
          if(history.status==='fulfilled'&&history.value)preparedReferences[c.symbol]=history.value;
          const missing=[];
          if(minutes.status!=='fulfilled')missing.push('Upstox intraday history request failed');
          if(history.status!=='fulfilled'||!history.value)missing.push('Upstox daily history failed validation or warm-up');
          if(missing.length){market.historyErrors??={};market.historyErrors[c.symbol]=missing;}
        })]);
        // Refresh executable quotes AFTER all slower history work. Never book an earlier quote.
        const refreshKeys=[...new Set([...heldKeys,...observed.map(c=>c.instrumentKey),'NSE_INDEX|Nifty 50'])];
        if(refreshKeys.length){
          let refreshed={};
          try{refreshed=await quotes(refreshKeys);}
          catch{
            market.quoteError='execution quote provider failed';
            market.entryPause=market.quoteError;
          }
          for(const key of refreshKeys){
            // A partial response must not implicitly preserve a discovery quote.
            delete market.quotes[key];
            if(refreshed[key]?.instrumentKey===key)market.quotes[key]=refreshed[key];
          }
        }
        market.references=preparedReferences;
      }
      for(let retry=0;retry<4;retry++){
        at=now();
        if(nowIST(at).ymd!==date||+at>=Date.parse(date+'T15:30:00+05:30'))
          return res.status(502).json({status:'session_closed_during_refresh',paperTrading:true,ordersExecuted:0});
        const current=retry?await read(FILE):first;validateSimulation(current.data);
        const result=transitionSimulation(current.data,market,{at,action,config});
        Object.assign(result.state.dailyCache,preparedReferences);
        if(!result.changed)return res.status(current.data.unresolved?.length?502:200).json({
          status:current.data.unresolved?.length?'partial':result.status,paperTrading:true});
        if(await write(result.state,current.sha))return res.status(result.status==='partial'?502:200).json({status:result.status,
          entryPause:result.state.lastCheck.entryPause,mode:'experimental-paper-only',paperTrading:true,bought:result.bought,checked:result.checked,
          dailyInvestment:config.dailyInvestment,fundingMode:config.fundingMode,sharesPerEntry:config.sharesPerEntry,
          strategyVersion:config.version,entryMode:config.entryMode??'baseline',executionRuleVersion:config.executionRuleVersion,
          setupMode:config.setupMode??null,exitMode:config.exitMode??'baseline',
          dayInvested:result.state.days[date]?.invested||0,positions:result.state.positions.length,
          candidates:result.state.suggestions,discovery:result.state.discovery,ordersExecuted:0});
      }
      throw Error('simulation state conflict');
    }catch{return res.status(502).json({status:'simulation_failed',reason:'check quote access, safety context and atomic ledger persistence; no real orders exist',paperTrading:true});}
  };
}
// Only new entries use the approved release selection. Existing positions keep
// their frozen saved policies, or original protection if no new policy exists.
export function createLiveSimulationHandler({registryLoader=loadLiveRegistry,env=process.env,...deps}={}){
  return async(req,res)=>{
    // Authenticate before any upstream reads. Risk-only protection never depends
    // on registry availability or waits for its network request.
    if(!requireCronAuth(req,res,{paperWatchdog:true}))return;
    if(req.method!=='POST')return res.status(405).json({error:'POST required'});
    let body=req.body;try{if(typeof body==='string')body=JSON.parse(body);}catch{}
    let live={members:[],fetchedAt:null};
    const needsRegistry=req.query?.action!=='risk'||body?.mode==='health';
    if(needsRegistry&&env.PAPER_SIMULATION_ENABLED==='true'&&env.UPSTOX_ACCESS_TOKEN&&env.GITHUB_TOKEN)
      try{live=await registryLoader();}catch{/* A missing registry pauses new entries, never existing-price exits. */}
    return createSimulationHandler({...deps,env,config:RELEASE_SIM_CONFIG,members:live.members,registryFetchedAt:live.fetchedAt})(req,res);
  };
}
export default createLiveSimulationHandler();
