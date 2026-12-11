import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const skippedDirs = new Set([".git", "node_modules", ".scaffold", ".amp"]);

function listFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (skippedDirs.has(name)) return [];
    const path = join(dir, name);
    return statSync(path).isDirectory() ? listFiles(path) : [path];
  });
}

function read(path: string): string {
  return readFileSync(join(root, path), "utf8");
}

function ftlMessageIds(path: string): string[] {
  return read(path)
    .split("\n")
    .filter((line) => /^[a-zA-Z][\w-]*\s*=/.test(line))
    .map((line) => line.split("=")[0].trim())
    .sort();
}

describe("repository policy", () => {
  const files = listFiles(root).map((path) => relative(root, path));

  it("keeps plugin source TypeScript-only", () => {
    expect(files.filter((f) => /^src\/.*\.(c|m)?jsx?$/.test(f))).toEqual([]);
  });

  it("has no stylesheet files", () => {
    expect(files.filter((f) => /\.(css|scss|less)$/.test(f))).toEqual([]);
  });

  it("points every tsconfig path alias at an existing directory", () => {
    const { paths } = JSON.parse(read("tsconfig.json")).compilerOptions as {
      paths: Record<string, string[]>;
    };
    const missing = Object.values(paths)
      .flat()
      .map((target) => target.replace(/\/\*$/, ""))
      .filter((target) => !existsSync(join(root, target)));
    expect(missing).toEqual([]);
  });

  it("defines the same Fluent message IDs for every locale", () => {
    const locales = readdirSync(join(root, "addon/locale"));
    const reference = readdirSync(join(root, "addon/locale/en-US")).sort();
    for (const locale of locales) {
      const localeDir = `addon/locale/${locale}`;
      expect(readdirSync(join(root, localeDir)).sort(), locale).toEqual(
        reference,
      );
      for (const file of reference) {
        expect(
          ftlMessageIds(`${localeDir}/${file}`),
          `${locale}/${file}`,
        ).toEqual(ftlMessageIds(`addon/locale/en-US/${file}`));
      }
    }
  });

  it("only references paths and npm scripts that exist in docs", () => {
    const scripts = Object.keys(
      (JSON.parse(read("package.json")) as { scripts: object }).scripts,
    );
    const docs = files.filter((f) =>
      /^(AGENTS|README)\.md$|\/AGENTS\.md$/.test(f),
    );
    const stale: string[] = [];
    for (const doc of docs) {
      const text = read(doc);
      for (const [, token] of text.matchAll(/`([^`\s]+)`/g)) {
        const path = token.startsWith("@/")
          ? token.replace(/^@\//, "src/").replace(/\/?\*$/, "")
          : token;
        if (
          /^(src|addon|typings|tests|\.github)\//.test(path) &&
          !existsSync(join(root, path))
        ) {
          stale.push(`${doc}: ${token}`);
        }
      }
      for (const [, script] of text.matchAll(/npm run ([\w:-]+)/g)) {
        if (!scripts.includes(script)) stale.push(`${doc}: npm run ${script}`);
      }
    }
    expect(stale).toEqual([]);
  });
});
