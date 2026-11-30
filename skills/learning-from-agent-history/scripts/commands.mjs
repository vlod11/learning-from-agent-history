// Parse command heads without executing them or retaining arbitrary arguments. Only program names from the fixed
// lists below are kept; anything else becomes "other".
import { win32 } from 'node:path';

const SUBCOMMANDS = {
  git: new Set('status diff log show branch remote fetch pull push add commit checkout switch worktree rev-parse'.split(' ')),
  npm: new Set('test run install ci build exec ls'.split(' ')),
  pnpm: new Set('test run install build exec'.split(' ')),
  yarn: new Set('test run install build'.split(' ')),
  node: new Set(['--test','--version']), python: new Set(['--version']),
  tailscale: new Set('ssh status version ip ping'.split(' ')),
  gh: new Set('pr issue api auth repo run'.split(' ')),
  docker: new Set('ps inspect logs compose build run'.split(' ')),
  systemctl: new Set('status is-active restart start stop'.split(' ')),
  vercel: new Set('deploy inspect ls'.split(' ')),
  spark: new Set('search read list calendar'.split(' ')),
};
const PROGRAMS = [
  'rg grep findstr find cat type head tail less more ls dir tree wc sort uniq cut tr awk sed diff jq echo printf',
  'mkdir rm rmdir cp mv touch chmod ln tar unzip zip 7z curl wget ssh scp rsync ping nslookup netstat ipconfig',
  'ps kill du df uname whoami hostname which where date sleep journalctl crontab npx python3 py pip pip3 uv pytest',
  'deno bun tsc eslint prettier cargo go dotnet java make sqlite3 psql ffmpeg ffprobe openssl base64 certutil',
  'winget choco scoop nvm wsl code explorer start tasklist taskkill schtasks reg sc icacls robocopy xcopy claude codex gemini',
  'get-content get-childitem select-string get-item get-itemproperty get-process get-service get-command get-date',
  'get-location get-scheduledtask get-scheduledtaskinfo get-ciminstance get-appxpackage get-filehash test-path resolve-path',
  'test-netconnection set-content add-content out-file new-item remove-item copy-item move-item rename-item set-itemproperty',
  'expand-archive compress-archive start-process stop-process start-sleep invoke-webrequest invoke-restmethod',
  'write-output write-host register-scheduledtask unregister-scheduledtask start-scheduledtask join-path new-object get-psdrive get-acl',
].join(' ').split(' ');
const known = new Set([...Object.keys(SUBCOMMANDS), ...PROGRAMS]);
// Shell syntax that starts a line without running a program: control flow and blocks.
const KEYWORDS = new Set('for foreach do done if then else elif fi while until case esac try catch finally function param begin process end return exit break continue'.split(' '));
// Words that only change how the next program runs.
const WRAPPERS = new Set(['sudo','nohup','time','exec','command','&']);

function tokenize(input) {
  const result=[]; let token='', quote=null, escaped=false;
  for (const ch of input) {
    if (escaped) { token+=ch; escaped=false; continue; }
    if (ch === '`' && quote !== "'") { escaped=true; continue; }
    if (quote) { if (ch === quote) quote=null; else token+=ch; continue; }
    if (ch === '"' || ch === "'") { quote=ch; continue; }
    if (/\s/.test(ch)) { if (token) {result.push(token);token='';} continue; }
    token+=ch;
  }
  if (token) result.push(token);
  return result;
}
// Statements split on ; newline && || & and |. A statement after a single | only filters the previous one's output.
function segments(input) {
  const out=[]; let q=null, escaped=false, start=0, piped=false;
  for (let i=0;i<input.length;i++) {
    const c=input[i]; if (escaped) {escaped=false;continue;} if(c==='`' && q!=="'"){escaped=true;continue;}
    if(q){if(c===q)q=null;continue;} if(c==='"'||c==="'"){q=c;continue;}
    if(c===';'||c==='\n'||c==='|'||c==='&') {
      if (c==='&' && input[i+1]!=='&' && !/[\s;]/.test(input[i-1] ?? ' ')) continue; // 2>&1, &> and the like
      const text=input.slice(start,i); out.push({text,piped});
      const doubled=input[i+1]===c; if(doubled)i++;
      // Data piped in from a removed here-string leaves nothing in front of the |: the next program is the real one.
      piped=c==='|' && !doubled && text.trim()!==''; start=i+1;
    }
  }
  out.push({text:input.slice(start),piped});return out;
}
const program = value => win32.basename(String(value || '').replaceAll('/', '\\')).replace(/\.exe$/i,'').toLowerCase();
// Drop variable and environment assignments and wrapper words in front of the program that actually runs.
function runTokens(parts) {
  for (let guard=0; parts.length && guard<8; guard++) {
    const first=parts[0];
    if (/^\$[\w:.]+$/.test(first) && parts[1]==='=') parts=parts.slice(2);
    else if (/^\$[\w:.]+=/.test(first)) parts=[first.slice(first.indexOf('=')+1),...parts.slice(1)].filter(Boolean);
    else if (/^[A-Za-z_]\w*=/.test(first) || WRAPPERS.has(first.toLowerCase())) parts=parts.slice(1);
    else if (/^[&({]+./.test(first)) parts=[first.replace(/^[&({]+/,''),...parts.slice(1)];
    else break;
  }
  return parts;
}
export function commandHeads(value) {
  let tokens=Array.isArray(value) ? value.map(String) : tokenize(String(value || ''));
  let raw=Array.isArray(value) ? value.join(' ') : String(value || '');
  for (let depth=0;depth<4;depth++) {
    const name=program(tokens[0]);
    const isPS=['pwsh','powershell'].includes(name), isCmd=name==='cmd', isSh=['bash','sh','zsh'].includes(name);
    if (!isPS && !isCmd && !isSh) break;
    const index=tokens.findIndex((t,i)=>i>0 && (isPS ? /^-(?:c|command)$/i.test(t) : isCmd ? /^\/c$/i.test(t) : /^-[a-z]*c[a-z]*$/i.test(t)));
    if(index<0 || !tokens[index+1]) return ['other'];
    const rest=tokens.slice(index+1).join(' '); raw=rest; tokens=tokenize(rest);
  }
  // Here-strings and heredocs carry programs or data, not shell statements; their bodies are not counted.
  raw=raw.replace(/@(['"])\r?\n[\s\S]*?\r?\n\1@/g, '');
  raw=raw.replace(/(<<-?[ \t]*(['"]?)(\w+)\2)([^\n]*)\n[\s\S]*?\n[ \t]*\3[ \t]*(?=\r?\n|$)/g, '$1$4');
  const heads=[];
  for (const {text,piped} of segments(raw)) {
    if (piped) continue;
    const parts=runTokens(tokenize(text.trim()));
    if (!parts.length || /^(?:cd|pushd|popd|set-location|push-location|pop-location|sl|export|set|source|\.)$/i.test(parts[0])) continue;
    if (KEYWORDS.has(parts[0].toLowerCase()) || parts[0].startsWith('$') || !/^[\w.~\\/:-]/.test(parts[0])) continue;
    const name=program(parts[0]); if (!known.has(name)) { heads.push('other'); continue; }
    const sub=(parts[1] || '').toLowerCase();
    heads.push(SUBCOMMANDS[name]?.has(sub) ? `${name} ${sub}` : name);
  }
  if(heads.includes('other')) return [...heads.filter(x=>x!=='other'),'other'];
  return heads.length ? heads : ['other'];
}
export const commandHead = value => commandHeads(value)[0];

const READ_ONLY = new Set([
  'git status','git diff','git log','git show','git branch','git rev-parse','tailscale status','tailscale version','tailscale ip',
  'rg','grep','findstr','cat','type','head','tail','less','more','ls','dir','tree','wc','sort','uniq','cut','tr','diff','jq','echo','printf',
  'which','where','whoami','hostname','uname','date','du','df','ps','journalctl','tasklist','get-content','get-childitem','select-string',
  'get-item','get-itemproperty','get-process','get-service','get-command','get-date','get-location','get-scheduledtask',
  'get-scheduledtaskinfo','get-ciminstance','get-appxpackage','get-filehash','test-path','resolve-path','write-output','write-host',
  'join-path','get-psdrive','get-acl',
]);
const LOCAL_WRITE = new Set(['mkdir','rm','rmdir','cp','mv','touch','chmod','ln','new-item','remove-item','copy-item','move-item','rename-item','set-content','add-content','out-file','set-itemproperty','expand-archive','compress-archive']);
export function commandCategory(head, command='') {
  const raw=Array.isArray(command)?command.join(' '):String(command);
  if (/(?:\bsystemctl\s+(?:restart|start|stop)\b|\bvercel\b[^\r\n]*\s--prod\b)/i.test(raw)) return 'production-or-service';
  if (/^(?:git (?:push|pull|fetch)|gh |ssh|scp|rsync|tailscale ssh|curl|wget|invoke-webrequest|invoke-restmethod|vercel)/.test(head)) return 'outward';
  if (/^systemctl (?:restart|start|stop)/.test(head)) return 'production-or-service';
  if (/^(?:npm (?:test|run|build|ci|install)|pnpm |yarn |node --test)/.test(head)) return 'local-build';
  if (head === 'sed') return /\bsed\s+(?:-[a-z]*i|--in-place)/i.test(raw) ? 'local-write' : 'read-only';
  if (READ_ONLY.has(head)) return 'read-only';
  if (LOCAL_WRITE.has(head)) return 'local-write';
  return 'unknown';
}
