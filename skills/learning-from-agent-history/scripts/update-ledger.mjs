import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { recordDecisions } from './ledger.mjs';
const args=process.argv.slice(2), value=(k,d)=>{const i=args.indexOf(k);return i<0?d:args[i+1];};
const file=value('--decisions'),ledger=value('--ledger',join(process.env.CODEX_HOME||join(homedir(),'.codex'),'harness','ledger.json'));
if(!file){console.error('Usage: update-ledger.mjs --decisions decisions.json [--ledger ledger.json]');process.exit(2);}
try{const payload=JSON.parse(readFileSync(file,'utf8'));console.log(`Recorded ${recordDecisions(ledger,payload)} decisions.`);}catch(e){console.error(e.message);process.exit(1);}
