import fs from 'node:fs';
import path from 'node:path';

const SOURCE = 'conventions.md';
const FOLDERS = ['src/game/', 'pocketbase/'];
const ROOT_TARGET = 'CLAUDE.md';
const NOTICE = `\`${SOURCE}\`에서 생성한 파일이다. 직접 고치지 않고 원본을 고친 뒤 \`npm run rules:generate\`를 돌린다.`;

const targetOf = (folder) => `${folder}CLAUDE.md`;

function splitByFolder(source) {
  const linesByTarget = new Map([
    [ROOT_TARGET, []],
    ...FOLDERS.map((folder) => [targetOf(folder), []]),
  ]);
  let current = { target: ROOT_TARGET, level: 0 };
  for (const line of source.trimEnd().split('\n')) {
    const level = /^(#+) /.exec(line)?.[1].length;
    if (level !== undefined) {
      const folder = FOLDERS.find((candidate) => line.includes(`\`${candidate}\``));
      if (folder !== undefined) {
        current = { target: targetOf(folder), level };
      } else if (level <= current.level) {
        current = { target: ROOT_TARGET, level: 0 };
      }
    }
    linesByTarget.get(current.target).push(line);
  }
  return linesByTarget;
}

function render(target, lines) {
  if (target !== ROOT_TARGET) {
    return `${NOTICE}\n\n${lines.join('\n').trim()}\n`;
  }
  const pointers = FOLDERS.map(
    (folder) =>
      `- \`${folder}\`의 파일을 만들거나 고치기 전에 \`${targetOf(folder)}\`가 컨텍스트에 없으면 읽는다.`,
  );
  return `${NOTICE}\n\n${pointers.join('\n')}\n\n${lines.join('\n').trim()}\n`;
}

const isCheck = process.argv.includes('--check');
let failed = false;
for (const [target, lines] of splitByFolder(fs.readFileSync(SOURCE, 'utf8'))) {
  if (lines.length === 0) {
    console.error(`${SOURCE}: ${target}에 넣을 절이 없다. 제목에 폴더 경로를 백틱으로 적는다`);
    failed = true;
    continue;
  }
  const expected = render(target, lines);
  if (!isCheck) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, expected);
    continue;
  }
  const actual = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : undefined;
  if (actual !== expected) {
    console.error(`${target}: ${SOURCE}와 다르다. npm run rules:generate를 돌린다`);
    failed = true;
  }
}
process.exitCode = failed ? 1 : 0;
