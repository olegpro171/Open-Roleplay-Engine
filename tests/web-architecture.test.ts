import { readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizePath, parseSync } from 'vite';
import { expect, it } from 'vitest';

const root = fileURLToPath(new URL('../src/web/', import.meta.url));
const layers = ['platform', 'styles', 'localization', 'ui', 'workspace', 'features', 'app', 'main'];
const moduleName = (path: string) => path.replace(/\.[jt]sx?$/, '');

function references(file: string) {
  const source = readFileSync(join(root, file), 'utf8');
  const { module, errors } = parseSync(file, source);
  if (errors.length) throw new Error(`Cannot analyze ${file}: ${errors[0].message}`);
  const edges: { path: string; eager: boolean }[] = [];
  function add(path: string | undefined, eager: boolean) {
    if (!path?.startsWith('.')) return;
    edges.push({ path: moduleName(posix.join(posix.dirname(file), path)), eager });
  }
  for (const item of module.staticImports) {
    add(item.moduleRequest.value, !item.entries.length || item.entries.some(entry => !entry.isType));
  }
  for (const item of module.staticExports) {
    for (const entry of item.entries) add(entry.moduleRequest?.value, !entry.isType);
  }
  for (const { moduleRequest } of module.dynamicImports) {
    const literal = source.slice(moduleRequest.start, moduleRequest.end);
    add(literal.match(/^['"]([^'"]+)['"]$/)?.[1], false);
  }
  return edges;
}

const modules = new Map(readdirSync(root, { recursive: true, encoding: 'utf8' }).map(normalizePath)
  .filter(file => /\.tsx?$/.test(file)).sort().map(file => [moduleName(file), references(file)]));

it('keeps shared browser code independent of its consumers and features independent of siblings', () => {
  const violations: string[] = [];
  for (const [from, edges] of modules) {
    const [source, feature] = from.split('/');
    if (!layers.includes(source)) violations.push(`${from} has no browser layer`);
    for (const { path } of edges) {
      const [target, otherFeature] = path.split('/');
      const outside = target === '..' && otherFeature !== 'shared' && otherFeature !== 'core';
      const upward = layers.indexOf(target) > layers.indexOf(source);
      const siblings = source === 'features' && target === 'features' && feature !== otherFeature;
      if (outside || upward || siblings) violations.push(`${from} imports ${path}`);
    }
  }
  expect(violations).toEqual([]);
});

it('has no cycles among eagerly loaded browser modules', () => {
  const visited = new Set<string>();
  const stack: string[] = [];
  function visit(name: string) {
    const index = stack.indexOf(name);
    if (index !== -1) throw new Error([...stack.slice(index), name].join(' -> '));
    if (visited.has(name)) return;
    visited.add(name);
    stack.push(name);
    for (const { path, eager } of modules.get(name) ?? []) {
      if (eager) visit(modules.has(path) ? path : path + '/index');
    }
    stack.pop();
  }
  for (const name of modules.keys()) visit(name);
});
