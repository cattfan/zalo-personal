#!/usr/bin/env node
/**
 * Extracts every TypeScript code fence (```ts / ```typescript) from README.md and README.en.md
 * and type-checks them with local `tsc` under strict + noUncheckedIndexedAccess + noUnusedLocals
 * against the workspace packages.
 *
 * Pure ESM with zero external dependencies.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const tscBin = path.join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc');

const README_FILES = ['README.md', 'README.en.md'];

/**
 * Discovers workspace package names under `packages/*` and maps each package name
 * to its built declaration entry (if available) or TypeScript source entry.
 */
async function discoverWorkspacePaths() {
  const packagesDir = path.join(repoRoot, 'packages');
  const paths = {};
  let usesSourceFiles = false;

  if (!existsSync(packagesDir)) return { paths, usesSourceFiles };

  const entries = await readdir(packagesDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const pkgDir = path.join(packagesDir, entry.name);
    const pkgJsonPath = path.join(pkgDir, 'package.json');
    if (!existsSync(pkgJsonPath)) continue;

    const pkg = JSON.parse(await readFile(pkgJsonPath, 'utf8'));
    if (typeof pkg.name !== 'string' || pkg.name.trim() === '') continue;

    const builtDts = path.join(pkgDir, 'dist', 'src', 'index.d.ts');
    const srcIndex = path.join(pkgDir, 'src', 'index.ts');

    if (existsSync(builtDts)) {
      paths[pkg.name] = [builtDts];
    } else if (existsSync(srcIndex)) {
      paths[pkg.name] = [srcIndex];
      usesSourceFiles = true;
    }
  }

  return { paths, usesSourceFiles };
}

/**
 * Looks at the few non-empty lines preceding a fence for an explicit filename
 * label such as `**`snapshot-store.ts`**` or `### `single.ts`` so sibling
 * snippets that import `./snapshot-store.ts` resolve cleanly.
 */
function inferFilename(lines, fenceStartIndex, usedNames, blockIndex) {
  const defaultName = `snippet-${String(blockIndex).padStart(2, '0')}.ts`;
  let checked = 0;

  for (let i = fenceStartIndex - 1; i >= 0 && checked < 3; i--) {
    const line = lines[i].trim();
    if (line === '') continue;
    checked++;

    const match = line.match(/^(?:\*\*|#{1,6}\s+)`([A-Za-z0-9_-]+\.ts)`/);
    if (match) {
      const candidate = match[1];
      if (!usedNames.has(candidate)) {
        return candidate;
      }
    }
    break;
  }

  return defaultName;
}

/**
 * Extracts all TypeScript fenced code blocks from a Markdown string.
 * Blocks tagged with `no-check` or `ignore` (e.g. ```ts no-check) are skipped.
 */
function extractTsSnippets(markdown) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const snippets = [];
  const usedNames = new Set();

  let inFence = false;
  let fenceMarker = '';
  let capture = false;
  let fenceStartLine = 0;
  let buffer = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (!inFence) {
      const openMatch = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
      if (!openMatch) continue;

      inFence = true;
      fenceMarker = openMatch[1];
      const infoTokens = openMatch[2].trim().toLowerCase().split(/\s+/).filter(Boolean);
      const lang = infoTokens[0] ?? '';
      const skip = infoTokens.includes('no-check') || infoTokens.includes('ignore');

      capture = (lang === 'ts' || lang === 'typescript') && !skip;
      fenceStartLine = i;
      buffer = [];
    } else {
      const closeChar = fenceMarker[0];
      const closePattern = new RegExp(`^ {0,3}${closeChar}{${fenceMarker.length},}\\s*$`);
      if (closePattern.test(line)) {
        if (capture) {
          const blockIndex = snippets.length + 1;
          const filename = inferFilename(lines, fenceStartLine, usedNames, blockIndex);
          usedNames.add(filename);
          snippets.push({
            index: blockIndex,
            filename,
            startLine: fenceStartLine + 2, // 1-based line number of first code line
            code: buffer.join('\n') + '\n',
          });
        }
        inFence = false;
        fenceMarker = '';
        capture = false;
        buffer = [];
      } else if (capture) {
        buffer.push(line);
      }
    }
  }

  return snippets;
}

async function main() {
  if (!existsSync(tscBin)) {
    throw new Error(`TypeScript compiler not found at ${tscBin}. Run "pnpm install" first.`);
  }

  const existingReadmes = README_FILES.filter((name) => existsSync(path.join(repoRoot, name)));
  if (existingReadmes.length === 0) {
    throw new Error(`None of ${README_FILES.join(', ')} exist at repository root.`);
  }

  const { paths, usesSourceFiles } = await discoverWorkspacePaths();
  if (Object.keys(paths).length === 0) {
    throw new Error('No workspace packages found under packages/*/package.json.');
  }

  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'zalo-readme-snippets-'));
  let totalSnippets = 0;
  let failed = false;

  try {
    for (const readmeName of existingReadmes) {
      const readmePath = path.join(repoRoot, readmeName);
      const markdown = await readFile(readmePath, 'utf8');
      const snippets = extractTsSnippets(markdown);

      if (snippets.length === 0) {
        console.log(`[readme-snippets] ${readmeName}: 0 TypeScript blocks (skipped)`);
        continue;
      }

      const workDir = path.join(tmpRoot, readmeName.replace(/[^A-Za-z0-9_-]/g, '_'));
      await mkdir(workDir, { recursive: true });

      // Mark as ESM so top-level await and NodeNext .ts resolution match the workspace.
      await writeFile(path.join(workDir, 'package.json'), JSON.stringify({ type: 'module' }, null, 2) + '\n');

      const snippetByFile = new Map();
      for (const snippet of snippets) {
        await writeFile(path.join(workDir, snippet.filename), snippet.code, 'utf8');
        snippetByFile.set(snippet.filename, snippet);
      }

      const tsconfig = {
        compilerOptions: {
          target: 'es2024',
          lib: ['es2024'],
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          strict: true,
          noUncheckedIndexedAccess: true,
          noUnusedLocals: true,
          noFallthroughCasesInSwitch: true,
          allowImportingTsExtensions: true,
          isolatedModules: true,
          skipLibCheck: true,
          noEmit: true,
          types: ['node'],
          typeRoots: [path.join(repoRoot, 'node_modules', '@types')],
          ...(usesSourceFiles ? { customConditions: ['source'] } : {}),
          paths,
        },
        include: snippets.map((s) => s.filename),
      };

      const tsconfigPath = path.join(workDir, 'tsconfig.json');
      await writeFile(tsconfigPath, JSON.stringify(tsconfig, null, 2) + '\n');

      try {
        execFileSync(process.execPath, [tscBin, '--noEmit', '-p', tsconfigPath], {
          cwd: workDir,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        totalSnippets += snippets.length;
        console.log(
          `[readme-snippets] PASS ${readmeName}: ${snippets.length} TypeScript blocks (${snippets.map((s) => s.filename).join(', ')})`,
        );
      } catch (err) {
        failed = true;
        const stdout = typeof err.stdout === 'string' ? err.stdout : '';
        const stderr = typeof err.stderr === 'string' ? err.stderr : '';
        const rawOutput = (stdout + '\n' + stderr).trim();

        console.error(`[readme-snippets] FAIL ${readmeName}:`);
        for (const outLine of rawOutput.split(/\r?\n/)) {
          const locMatch = outLine.match(/^([^\s(]+)\((\d+),(\d+)\):(.*)$/);
          if (locMatch) {
            const [, file, lineStr, colStr, rest] = locMatch;
            const snippet = snippetByFile.get(path.basename(file));
            if (snippet) {
              const readmeLine = snippet.startLine + Number(lineStr) - 1;
              console.error(`  ${readmeName}:${readmeLine}:${colStr} [${snippet.filename} #${snippet.index}]${rest}`);
              continue;
            }
          }
          console.error(`  ${outLine}`);
        }
      }
    }
  } finally {
    await rm(tmpRoot, { recursive: true, force: true });
  }

  if (failed) {
    process.exitCode = 1;
    return;
  }

  console.log(`[readme-snippets] All ${totalSnippets} TypeScript blocks across ${existingReadmes.length} README files typechecked cleanly.`);
}

await main();
