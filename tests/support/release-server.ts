import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Controlled server entry for packaging/startup tests. The real application is
// exercised separately; these fixtures make readiness and failure deterministic.
export const releaseServer = `
import {createServer} from 'node:http';
const server=createServer((request,response)=>{
  response.setHeader('content-type',request.url==='/api/session'?'application/json':'text/html');
  response.end(request.url==='/api/session'?JSON.stringify({desktop:true,authenticated:request.method==='POST'}):'<title>ORE</title>');
});
server.listen(Number(process.env.ROLEPLAY_PORT),'127.0.0.1',()=>{
  const url='http://127.0.0.1:'+server.address().port;
  console.log('Local: '+url);
  process.send?.({type:'ready',url});
});
function stop(){server.close(()=>process.exit(0));}
process.on('SIGTERM',stop);process.on('SIGINT',stop);process.on('disconnect',stop);
`;

export function createHistoricalStory(file: string, text: string) {
  const db = new Database(file);
  try {
    db.exec(readFileSync(resolve('migrations/0001_initial.sql'), 'utf8'));
    db.prepare(`INSERT INTO turns (id, position, complete, user_id, user_revision, user_text, assistant_id, assistant_revision, assistant_text)
      VALUES ('turn', 1, 1, 'user', 0, ?, 'assistant', 0, 'reply')`).run(text);
    db.pragma('user_version=1');
  } finally { db.close(); }
}
