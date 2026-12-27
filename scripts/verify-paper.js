// Read-only history walker. Each file version is a single immutable event.
// Use full Git history from the last unsequenced ledger through HEAD.
import {execFileSync} from 'node:child_process';
import {closeSync,openSync,writeSync} from 'node:fs';
import {createStudy} from '../research/forward-study.js';
import {validateSimulation} from '../api/_paper-simulation.js';
const file='data/paper-simulation.json';
const git=(...args)=>execFileSync('git',args,{encoding:'utf8',maxBuffer:64*1024*1024}).trim();
const load=sha=>JSON.parse(git('show',sha+':'+file));
const head=validateSimulation(load('HEAD'));
const n=head.entryEvidence?.sequence??0;
if(!Number.isSafeInteger(n)||n<0)throw Error('Invalid event sequence');
const versions=git('log','--first-parent','--format=%H','-n',String(n+1),'HEAD','--',file).split('\n').reverse();
if(versions.length!==n+1)throw Error('Missing starting ledger. Fetch history back to the last pre-release observation.');
const dataset=process.argv.slice(2).find(a=>a.startsWith('--dataset='))?.slice(10);
const journal=process.argv.slice(2).find(a=>a.startsWith('--journal='))?.slice(10);
const fd=dataset?openSync(dataset,'wx'):null;
const archive=journal?openSync(journal,'wx'):null;
try{
  const study=createStudy({onOutcome:row=>{if(fd!==null)writeSync(fd,JSON.stringify(row)+'\n');}});
  let last=load(versions[0]);
  if(archive!==null)writeSync(archive,JSON.stringify({base:versions[0],initial:last})+'\n');
  if(last.entryEvidence?.sequence)throw Error('Missing initial event');
  for(const sha of versions.slice(1)){
    const saved=load(sha);
    study.observe(last,saved);
    if(archive!==null)writeSync(archive,JSON.stringify({sha,event:saved.entryEvidence,config:saved.config,
      check:saved.lastCheck,cash:saved.cash,contributions:saved.contributions})+'\n');
    last=saved;
  }
  console.log(JSON.stringify({baseline:versions[0],through:versions.at(-1),...study.report()},null,2));
}finally{if(fd!==null)closeSync(fd);if(archive!==null)closeSync(archive);}
