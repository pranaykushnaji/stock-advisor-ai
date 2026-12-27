import {classifyFilings,eventMemory,filingQueue} from './_filing-research.js';
import {nowIST} from './_market-calendar.js';
import {loadLiveRegistry} from './_live-registry.js';
import {savedResearchContext} from './_paper-research-context.js';
import {readSimulationJson} from './_paper-simulation-handler.js';

export async function morningResearch({env=process.env,now=()=>new Date(),registry=loadLiveRegistry,
  read=path=>readSimulationJson(path,env).then(r=>r.data),classify,save,diagnostic=false}){
  const [universe,snap,account]=await Promise.all([registry(),read('data/nse-snapshot.json'),read('data/paper-simulation.json')]);
  const at=now(),date=nowIST(at).ymd,age=at.getTime()-Date.parse(snap.fetchedAt);
  if(!Number.isFinite(age)||age<0||age>4*3600000||snap.diag?.announcements!==true||
    !Array.isArray(snap.data?.announcements)||!Array.isArray(snap.data?.surveillance)||snap.diag.surveillance!==true)
    throw Error('Morning filing or surveillance feed unavailable');
  const members=universe.members,held=account.positions.map(p=>p.ticker);
  const queue=filingQueue({members,held,announcements:snap.data.announcements,
    surveillance:snap.data.surveillance,date,now:at.getTime()});
  const {events,...metrics}=await classifyFilings(queue,{key:env.GROQ_API_KEY,now:()=>now().getTime(),classify});
  const watch=events.filter(e=>!e.negative&&!held.includes(e.symbol)).map(catalyst=>({
    ticker:catalyst.symbol,source:'overnight-filing',catalyst}));
  const coverage={registryAt:universe.fetchedAt,snapshotAt:snap.fetchedAt,
    eligible:members.filter(m=>m.instrumentKey&&['mid','small'].includes(m.marketCapBucket)).length,
    filingCandidates:queue.length,linkedCandidates:queue.filter(([,items])=>items.some(i=>i.url)).length,
    verifiedPositive:watch.length,adverse:events.filter(e=>e.negative).length,
    excerpts:snap.diag.excerpts??0,...metrics};
  const builtAt=now().toISOString();
  const build=previous=>({date,builtAt,watch,coverage,...eventMemory(previous,events,Date.parse(builtAt))});
  if(diagnostic){
    const study=build(null);
    const context=savedResearchContext({watchlist:study},now(),[
      ...members,...account.positions.map(p=>({...p,marketCapBucket:'mid'}))
    ]);
    const usable=Object.values(context.researchBySymbol).filter(r=>r.verified||r.negative).length;
    return {status:'checked',paperTrading:true,ordersExecuted:0,writes:0,
      events:study.events.length,usable,coverage:study.coverage};
  }
  const written=await save(build);
  if(!written)throw Error('Unable to save morning research');
  return {status:'ok',date,coverage,watchlist:watch.map(w=>w.ticker),paperTrading:true,ordersExecuted:0};
}
