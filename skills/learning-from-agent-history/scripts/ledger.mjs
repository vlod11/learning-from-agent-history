import { createHash } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';

export const fingerprint = proposal => createHash('sha256').update(JSON.stringify(proposal)).digest('hex');
function readLedger(path) {
  if(!existsSync(path))return {version:1,entries:[]};
  const data=JSON.parse(readFileSync(path,'utf8'));
  if(!Array.isArray(data.entries))throw new Error('Invalid ledger entries; refusing to overwrite');
  return data;
}
function writeLedger(path, data) {
  mkdirSync(dirname(path),{recursive:true});
  const temp=path+'.'+process.pid+'.tmp';writeFileSync(temp,JSON.stringify(data,null,2)+'\n',{encoding:'utf8',flag:'wx'});renameSync(temp,path);
}
export function recordProposals(path,data,reviewPath) {
  const ledger=readLedger(path),date=data.generated||new Date().toISOString().slice(0,10);
  for(const p of data.proposals){
    const hash=fingerprint(p), old=ledger.entries.find(e=>e.id===p.id && e.fingerprint===hash);
    if(old){old.last_seen=date;continue;}
    ledger.entries.push({id:p.id,fingerprint:hash,status:'proposed',title:p.title,block:p.block,level:p.level,agents:p.agents||data.target_agents||[],history_agents:data.history_agents||[],evidence_sources:p.evidence_sources||data.history_paths||[],review:reviewPath,changed:date,last_seen:date,history:[{date,change:'proposed'}]});
  }
  ledger.last_review=date;writeLedger(path,ledger);
  return ledger;
}
export function recordDecisions(path,payload) {
  const ledger=readLedger(path), map={accept:'accepted',later:'deferred',reject:'rejected'};
  if(!payload || typeof payload.decisions!=='object' || !payload.decisions) throw new Error('Expected decisions object with proposal fingerprints');
  const updates=[];
  for(const [id,decision] of Object.entries(payload.decisions)) {
    if(!map[decision?.decision])throw new Error(`Invalid decision: ${id}`);
    const item=ledger.entries.find(e=>e.id===id && e.fingerprint===decision.fingerprint);
    if(!item)throw new Error(`No matching proposal revision: ${id}`);
    updates.push([item,decision]);
  }
  const date=new Date().toISOString().slice(0,10);
  for(const [item,d] of updates){item.status=map[d.decision];if(d.note)item.note=String(d.note);(item.history??=[]).push({date,change:item.status});}
  writeLedger(path,ledger);return updates.length;
}
