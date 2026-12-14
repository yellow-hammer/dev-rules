import { DEFAULT_PARSE_FRONT_MATTER } from '@docusaurus/utils';
import { strToU8, zipSync } from 'fflate';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import gfm from 'remark-gfm';
import parse from 'remark-parse';
import { unified } from 'unified';
import { visit } from 'unist-util-visit';

const markdown = unified().use(parse).use(gfm);
const skill = 'skills/1c-standards/';
const read = (file) => readFileSync(file, 'utf8');
const encode = (name) => name.split('/').map(encodeURIComponent).join('/');

// Границы берём из дерева Markdown. В примерах кода ссылки и заголовки остаются как есть.
function omitSections(tree, titles, source) {
  if (!Array.isArray(titles)) throw new Error(source + ': skillExclude должен быть списком');
  const excluded = new Set(titles);
  const headings = tree.children.filter((node) => node.type === 'heading');
  const ranges = [];
  for (const [i, heading] of headings.entries()) {
    const title = heading.children.map((part) => part.value).join('');
    if (!excluded.delete(title)) continue;
    const end = headings.slice(i + 1).find((node) => node.depth <= heading.depth);
    ranges.push([
      heading.position.start.offset,
      end?.position.start.offset ?? tree.position.end.offset,
      '',
    ]);
  }
  if (excluded.size) throw new Error(`${source}: нет раздела ${[...excluded].join(', ')}`);
  return ranges;
}

function render(page, text, pages, resolveAsset, offline) {
  const tree = markdown.parse(text);
  const edits = offline ? omitSections(tree, page.frontMatter.skillExclude || [], page.source) : [];
  visit(tree, ['link', 'image', 'definition'], (node) => {
    const start = node.position.start.offset;
    const end = node.position.end.offset;
    if (edits.some(([a, b]) => a <= start && end <= b)) return;
    if (offline && node.type === 'image') {
      edits.push([start, end, '']);
      return;
    }
    if (/^(?:[a-z]+:|\/\/)/i.test(node.url)) return;
    const [, pathname, suffix] = /^([^?#]*)(.*)$/.exec(node.url);
    const path = decodeURIComponent(pathname);
    const source = path ? posix.join(posix.dirname(page.source), path) : page.source;
    const doc = pages.get(source);
    let url;
    if (doc) {
      url = offline ? posix.relative(posix.dirname(page.file), doc.file) : doc.url;
    } else {
      url = resolveAsset(path, source, page, offline);
    }
    const raw = text.slice(start, end);
    const offset = raw.lastIndexOf(node.url);
    if (offset < 0) throw new Error(`${page.source}: не удалось разобрать ${node.url}`);
    edits.push([start + offset, start + offset + node.url.length, url + suffix]);
  });
  let result = text;
  for (const [start, end, replacement] of edits.sort((a, b) => b[0] - a[0])) {
    result = result.slice(0, start) + replacement + result.slice(end);
  }
  const header = tree.children[0];
  const title = header?.type === 'heading' && header.depth === 1 ? '' : '# ' + page.title + '\n\n';
  return title + result.trim() + '\n';
}

export async function publish({ siteDir, outDir, siteConfig, pages }) {
  const base = new URL(siteConfig.baseUrl, siteConfig.url).href;
  const write = (name, data) => {
    const file = join(outDir, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
  };
  const docs = new Map();
  const paths = new Set(['contents.md']);
  for (const page of pages) {
    if (page.draft || page.unlisted) continue;
    const source = page.source.slice('@site/docs/'.length);
    const file = (page.slug.replace(/^\/|\/$/g, '') || 'index') + '.md';
    if (
      !page.source.startsWith('@site/docs/') ||
      source.split('/').includes('..') ||
      docs.has(source) ||
      !/^[a-z0-9_/-]+\.md$/.test(file) ||
      paths.has(file)
    ) {
      throw new Error('Проверьте путь страницы ' + page.source);
    }
    paths.add(file);
    docs.set(source, { ...page, source, file, url: base + 'llms/' + file });
  }
  if (!docs.size) throw new Error('Нет опубликованных стандартов');

  // Docusaurus встраивает небольшие картинки в HTML и меняет имена вложений.
  // Для Markdown сохраняем исходные файлы отдельно, только по ссылкам из документации.
  const resolveAsset = (path, source, page, offline) => {
    const route = path.replace(/^\//, '');
    if (
      path.startsWith('/') &&
      !route.split('/').includes('..') &&
      existsSync(join(outDir, route))
    ) {
      return base + encode(route);
    }
    if (
      !source.startsWith('../') &&
      !source.includes('\\') &&
      existsSync(join(outDir, source + '.html'))
    ) {
      // Виртуальные разделы Docusaurus в архиве заменяет общий указатель.
      return offline
        ? posix.relative(posix.dirname(page.file), 'contents.md')
        : base + encode(source);
    }
    if (
      source.startsWith('../') ||
      source.includes('\\') ||
      !/\.(?:png|jpg|st|json|erf)$/i.test(source)
    ) {
      throw new Error(`${page.source}: неизвестная ссылка ${path}`);
    }
    const target = 'llms/assets/' + source;
    write(target, readFileSync(join(siteDir, 'docs', source)));
    return base + encode(target);
  };

  const title = '# ' + siteConfig.title + '\n\n> ' + siteConfig.tagline;
  const list = [title, '', '[Полный текст](' + base + 'llms-full.txt)', '', '## Стандарты', ''];
  const full = [title];
  const contents = ['# Указатель стандартов', ''];
  const archive = { LICENSE: readFileSync(join(siteDir, 'LICENSE')) };
  const sorted = [...docs.values()].sort((a, b) => a.slug.localeCompare(b.slug, 'en'));
  for (const page of sorted) {
    const filePath = join(siteDir, 'docs', page.source);
    const { content } = await DEFAULT_PARSE_FRONT_MATTER({ filePath, fileContent: read(filePath) });
    const body = render(page, content, docs, resolveAsset, false);
    write('llms/' + page.file, body);
    list.push(`- [${page.title}](${page.url})`);
    full.push(body.trim());
    contents.push(`- [${page.title}](${page.file})`);
    archive[skill + 'references/' + page.file] = strToU8(
      render(page, content, docs, resolveAsset, true)
    );
  }
  const instructions = read(join(siteDir, 'scripts/standards/SKILL.md'));
  archive[skill + 'SKILL.md'] = strToU8(instructions);
  archive[skill + 'references/contents.md'] = strToU8(contents.join('\n') + '\n');
  visit(markdown.parse(instructions), 'link', ({ url }) => {
    if (url.startsWith('references/') && !archive[skill + url]) {
      throw new Error('В навыке отсутствует ' + url);
    }
  });
  write('llms.txt', list.join('\n') + '\n');
  write('llms-full.txt', full.join('\n\n') + '\n');
  write('1c-standards.zip', zipSync(archive, { mtime: new Date(2000, 0, 1) }));
}
