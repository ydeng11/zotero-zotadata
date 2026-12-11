import { builtinModules } from "node:module";
import js from "@eslint/js";
import tseslint from "typescript-eslint";

const parentImport = {
  regex: "^\\.\\./(?!.*(?:package\\.json$|tests/__mocks__/))",
  message:
    "Import through a path alias such as @/shared/core instead of a parent-relative path.",
};

const nodeBuiltinImport = {
  regex: `^(node:|(${builtinModules.join("|")})(/|$))`,
  message:
    "Plugin code runs inside Zotero, not Node. Use Zotero APIs such as Zotero.File or Zotero.HTTP.",
};

const noThenChain = {
  selector: "CallExpression[callee.property.name='then']",
  message: "Use async/await instead of .then() chains.",
};

const noDirectPrefs = {
  selector: "MemberExpression[object.name='Zotero'][property.name='Prefs']",
  message:
    "Read and write preferences through PreferencesManager (or getZotadataPref). Zotero.Prefs takes (name, global), not a default value.",
};

export default tseslint.config(
  {
    ignores: [
      "dist/",
      ".scaffold/",
      "node_modules/",
      ".amp/",
      "attachment-finder.js", // Legacy file
      "bootstrap.js",
      "addon/bootstrap.js",
      "addon/prefs.js",
      "build.sh",
      "run-tests.js",
      "tests/",
      "*.config.js",
      "*.config.mjs",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: {
        Zotero: "readonly",
        Components: "readonly",
        Services: "readonly",
        ChromeUtils: "readonly",
        window: "readonly",
        document: "readonly",
        _globalThis: "readonly",
        addon: "readonly",
        ztoolkit: "readonly",
      },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          caughtErrors: "none",
          varsIgnorePattern: "^_",
        },
      ],
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/explicit-function-return-type": "off",
      "@typescript-eslint/explicit-module-boundary-types": "off",
      "@typescript-eslint/no-non-null-assertion": "warn",
      "prefer-const": "error",
      "no-var": "error",
    },
  },
  {
    files: ["src/**/*.ts"],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/consistent-type-definitions": ["error", "interface"],
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { disallowTypeAnnotations: false },
      ],
      "@typescript-eslint/naming-convention": [
        "error",
        { selector: "typeLike", format: ["PascalCase"] },
      ],
      "no-restricted-imports": ["error", { patterns: [parentImport] }],
    },
  },
  {
    files: ["src/**/*.ts"],
    ignores: ["src/__tests__/**"],
    rules: {
      "@typescript-eslint/explicit-module-boundary-types": "error",
      "no-restricted-imports": [
        "error",
        { patterns: [parentImport, nodeBuiltinImport] },
      ],
      "no-restricted-syntax": ["error", noThenChain, noDirectPrefs],
    },
  },
  {
    files: ["src/ui/PreferencesManager.ts"],
    rules: { "no-restricted-syntax": ["error", noThenChain] },
  },
  {
    files: ["**/*.d.ts"],
    rules: {
      "@typescript-eslint/no-unsafe-declaration-merging": "off",
    },
  },
);
