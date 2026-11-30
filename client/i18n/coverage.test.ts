import fs from 'fs';
import path from 'path';
import ts from 'typescript';
import { en } from './en';
import { zhTW } from './zh-TW';

const clientRoot = path.resolve(__dirname, '..');
const sourceRoots = ['app', 'screens', 'components', 'contexts', 'hooks', 'services', 'utils']
  .map(directory => path.join(clientRoot, directory));

function collectSourceFiles(directory: string): string[] {
  const entries = fs.readdirSync(directory, { withFileTypes: true });
  return entries.flatMap(entry => {
    const filePath = path.join(directory, entry.name);
    if (entry.isDirectory()) return collectSourceFiles(filePath);
    if (!entry.isFile() || !/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return [];
    return [filePath];
  });
}

function collectTranslationKeys(filePath: string): Array<{ key: string; line: number }> {
  const source = ts.createSourceFile(filePath, fs.readFileSync(filePath, 'utf8'), ts.ScriptTarget.Latest, true);
  const keys: Array<{ key: string; line: number }> = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const expression = node.expression;
      const isTranslateCall = ts.isIdentifier(expression) && expression.text === 't'
        || ts.isPropertyAccessExpression(expression)
          && expression.name.text === 'current'
          && ts.isIdentifier(expression.expression)
          && expression.expression.text.endsWith('tRef');
      const firstArgument = node.arguments[0];
      if (isTranslateCall && firstArgument && (
        ts.isStringLiteral(firstArgument) || ts.isNoSubstitutionTemplateLiteral(firstArgument)
      )) {
        keys.push({
          key: firstArgument.text,
          line: source.getLineAndCharacterOfPosition(firstArgument.getStart(source)).line + 1,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return keys;
}

describe('static translation coverage', () => {
  it('all literal UI translation keys exist in English and Traditional Chinese', () => {
    const missing: string[] = [];
    for (const root of sourceRoots) {
      if (!fs.existsSync(root)) continue;
      for (const filePath of collectSourceFiles(root)) {
        for (const { key, line } of collectTranslationKeys(filePath)) {
          if (!(key in en)) missing.push(`${path.relative(clientRoot, filePath)}:${line} en ${key}`);
          if (!(key in zhTW)) missing.push(`${path.relative(clientRoot, filePath)}:${line} zh-TW ${key}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
