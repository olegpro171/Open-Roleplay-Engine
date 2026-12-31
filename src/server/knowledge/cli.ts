import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { applicationRoot } from '../installation.js';
import { operatorGroups } from '../operator-actions.js';
import { technicalTopics } from './catalog.js';
import { compileFrom, contracts, extractFacts, readContracts, readMaterials } from './compiler.js';
import { evaluateRelevance } from './editorial.js';
import { factImpact } from './impact.js';
import { searchQuery } from './index.js';
import { parseFacts } from './parser.js';
import { buildSearch } from './search.js';

function previousFacts(ref: string) {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: applicationRoot, encoding: 'utf8' });
  const commit = git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim();
  const previous = new Map<string, string>();
  for (const path of git('ls-tree', '--name-only', '-r', commit, '--', ...contracts).trim().split('\n').filter(Boolean)) {
    for (const fact of parseFacts(git('show', commit + ':' + path), path)) previous.set(fact.id, fact.content);
  }
  return previous;
}

function emit(path: string, data: unknown) {
  const file = join(applicationRoot, 'dist', path, 'index.json');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data) + '\n');
}

function run(command: string, args: string[]) {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true, options: { review: { type: 'boolean' }, guide: { type: 'boolean' } },
  });
  if (values.review && !['check', 'search', 'relevance'].includes(command)) {
    throw new Error('--review is only available for check, search and relevance.');
  }
  if (values.guide && command !== 'search') throw new Error('--guide is only available for search.');
  if (command === 'search' && !positionals.length) throw new Error('Expected search [--review] [--guide] <query>.');
  if (command !== 'search' && positionals.length > (command === 'impact' ? 1 : 0)) throw new Error('Unexpected arguments.');
  // Keep the reference list usable while an article has unresolved links.
  if (command === 'list') {
    for (const [topic, { title }] of Object.entries(technicalTopics)) console.log('technical', topic, title);
    for (const { audience, topic } of readMaterials(applicationRoot)) console.log(audience, topic);
    for (const { id, source } of extractFacts(readContracts(applicationRoot)).values()) console.log(id, source);
    for (const [tool, { actions }] of Object.entries(operatorGroups)) console.log(tool, Object.keys(actions).sort().join(' '));
    return;
  }
  const compiled = compileFrom(applicationRoot, { review: values.review });
  const { index, guide, warnings } = compiled;
  for (const warning of warnings) console.warn(warning);
  if (values.review) console.log('LOCAL PREVIEW including unapproved review.json entries.');
  console.log(`${index.technical.length} technical topics, ${index.facts.length} facts, ${index.articles.length} articles, ${index.operator.length} operator documents.`);
  console.log(`${index.phrases.reduce((count, row) => count + row.terms.length, 0)} search phrases, ${compiled.checks.length} editorial checks.`);
  switch (command) {
    case 'build':
      emit('guide', guide);
      emit('server/knowledge', index);
      break;
    case 'check': break;
    case 'search': {
      const target = values.guide ? guide : index;
      const query = searchQuery.parse(positionals.join(' '));
      const results = buildSearch(target)(query);
      console.log(`${values.guide ? 'Guide' : 'MCP'} results for "${query}"`);
      if (!results.length) console.log('No matches.');
      for (const [rank, topic] of results.entries()) console.log(rank + 1, topic);
      break;
    }
    case 'relevance': {
      const results = evaluateRelevance(compiled);
      for (const { passed, query, index, topic, top, results: ids } of results) {
        console.log(passed ? 'PASS' : 'FAIL', index, JSON.stringify(query), `expected ${topic} in top ${top}, found`, ids.join(' ') || '(none)');
      }
      const failed = results.filter(row => !row.passed).length;
      if (failed) throw new Error(`${failed} of ${results.length} editorial checks failed.`);
      if (!results.length) console.log('No editorial expectations to evaluate.');
      break;
    }
    case 'impact': {
      const [ref = 'HEAD'] = positionals;
      const changes = factImpact(index, previousFacts(ref));
      console.log(`${changes.length} fact changes since ${ref}`);
      for (const change of changes) console.log(change.change, change.id, ...change.affected);
      break;
    }
    default: throw new Error('Expected build, check, list, search, relevance or impact.');
  }
}

try {
  run(process.argv[2], process.argv.slice(3));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
