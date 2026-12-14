import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { posix } from 'node:path';
import test from 'node:test';
import { DEFAULT_PARSE_FRONT_MATTER } from '@docusaurus/utils';
import { strFromU8, unzipSync } from 'fflate';
import gfm from 'remark-gfm';
import parse from 'remark-parse';
import { unified } from 'unified';
import { visit } from 'unist-util-visit';
import { publish } from './publish.mjs';

const markdown = unified().use(parse).use(gfm);
const read = (name) => readFileSync('build/' + name, 'utf8');
const base = 'https://yellow-hammer.github.io/dev-rules/';
const index = read('llms.txt');
const full = read('llms-full.txt');
const archive = unzipSync(readFileSync('build/1c-standards.zip'));
const root = 'skills/1c-standards/';
const refs = root + 'references/';
const pages = [];

visit(markdown.parse(index), 'link', ({ url }) => {
  if (url.startsWith(base + 'llms/')) pages.push(url.slice((base + 'llms/').length));
});

test('Все открытые страницы и их примеры кода попали в полный текст', async () => {
  const snippets = (text) => {
    const blocks = [];
    visit(markdown.parse(text), 'code', ({ value }) => {
      blocks.push(value);
    });
    return blocks;
  };
  const expected = [];
  let count = 0;
  for (const file of readdirSync('docs', { recursive: true })) {
    if (!/\.mdx?$/.test(file)) continue;
    const filePath = 'docs/' + file;
    const { frontMatter, content } = await DEFAULT_PARSE_FRONT_MATTER({
      filePath,
      fileContent: readFileSync(filePath, 'utf8'),
    });
    if (frontMatter.draft || frontMatter.unlisted) continue;
    count++;
    expected.push(...snippets(content));
  }
  assert.equal(pages.length, count);
  assert.deepEqual(snippets(full).sort(), expected.sort());
});

test('Указатель ведёт на Markdown, полный текст содержит каждую страницу один раз', () => {
  assert.match(index, /^# .+\n\n> /);
  assert.ok(index.includes(base + 'llms-full.txt'));
  assert.ok(pages.includes('index.md') && pages.includes('metadata/documents.md'));
  assert.equal(new Set(pages).size, pages.length);
  for (const name of pages) {
    const body = read('llms/' + name);
    assert.match(body, /^# /);
    assert.equal(full.split(body).length, 2, name);
  }
  visit(markdown.parse(full), ['link', 'image', 'definition'], ({ url }) => {
    const link = new URL(url);
    if (!link.href.startsWith(base)) return;
    const file = 'build/' + decodeURIComponent(link.pathname.slice(new URL(base).pathname.length));
    assert.ok(
      [file, file + '.html', file + '/index.html'].some((name) =>
        statSync(name, { throwIfNoEntry: false })?.isFile()
      ),
      url
    );
  });
});

test('В архиве есть лицензия, один навык и полный локальный справочник без иллюстраций', () => {
  assert.deepEqual(
    Object.keys(archive).sort(),
    ['LICENSE', root + 'SKILL.md', refs + 'contents.md', ...pages.map((name) => refs + name)].sort()
  );
  assert.equal(strFromU8(archive.LICENSE), readFileSync('LICENSE', 'utf8'));
  assert.match(strFromU8(archive[root + 'SKILL.md']), /^---\nname: 1c-standards\n/);
  for (const [file, bytes] of Object.entries(archive)) {
    if (!file.endsWith('.md')) continue;
    const tree = markdown.parse(strFromU8(bytes));
    visit(tree, ['image', 'imageReference'], () => assert.fail(file));
    visit(tree, ['link', 'definition'], ({ url }) => {
      if (/^[a-z]+:/i.test(url)) return;
      const target = posix.join(posix.dirname(file), url.split('#')[0]);
      assert.ok(archive[target], file + ' → ' + url);
    });
  }
});

test('Объяснения остаются на сайте, требования и примеры кода сохраняются в навыке', () => {
  const name = 'prefix_comments.md';
  const page = read('llms/' + name);
  const offline = strFromU8(archive[refs + name]);
  assert.match(page, /## Почему это важно\?/);
  assert.doesNotMatch(offline, /## Почему это важно\?/);
  assert.match(offline, /прф<Наименование>/);
  assert.match(offline, /причину добавления/);
  assert.match(strFromU8(archive[refs + 'metadata/documents.md']), /\(\.\.\/prefix_comments\.md\)/);
});

test('Сборка отклоняет пустой указатель и коллизии адресов', async () => {
  const page = { source: '@site/docs/intro.md', slug: '/' };
  const run = (pages) => publish({ siteConfig: { url: base, baseUrl: '/' }, pages });
  await assert.rejects(
    run([
      { ...page, draft: true },
      { ...page, unlisted: true },
    ]),
    /Нет опубликованных/
  );
  await assert.rejects(run([page, { ...page, source: '@site/docs/index.md' }]), /Проверьте путь/);
});
