import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applicationRoot } from '../installation.js';
import { operatorIndex } from './index.js';
import { knowledgeReader } from './query.js';

async function load() {
  if (import.meta.url.endsWith('.ts')) {
    const { compileFrom } = await import('./compiler.js');
    return knowledgeReader(compileFrom(applicationRoot).index);
  }
  const path = join(applicationRoot, 'dist/server/knowledge/index.json');
  return knowledgeReader(operatorIndex.parse(JSON.parse(readFileSync(path, 'utf8'))));
}

let reader: ReturnType<typeof load> | undefined;
export async function queryKnowledge(request: Parameters<ReturnType<typeof knowledgeReader>>[0]) {
  reader ??= load().catch(error => {
    reader = undefined;
    throw error;
  });
  return (await reader)(request);
}
