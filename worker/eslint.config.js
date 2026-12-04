import js from "@eslint/js";
import tseslint from "typescript-eslint";

const TYPED_FILES = ["src/**/*.ts", "test/**/*.ts"];

export default tseslint.config(
  {
    ignores: ["node_modules/", "dist/", ".wrangler/", "coverage/", "worker-configuration.d.ts"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "max-lines-per-function": ["error", { max: 75, skipBlankLines: true, skipComments: true }],
      "max-lines": ["error", { max: 600, skipBlankLines: true, skipComments: true }],
      complexity: ["error", { max: 15 }],
      "max-depth": ["error", { max: 5 }],
      "max-params": ["error", { max: 8 }],
      "@typescript-eslint/no-explicit-any": "error",
    },
  },
  {
    files: TYPED_FILES,
    languageOptions: {
      parserOptions: { project: ["./tsconfig.json", "./test/tsconfig.json"], tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
    },
  },
  {
    files: ["scripts/**/*.mjs"],
    languageOptions: { globals: { console: "readonly", process: "readonly" } },
  },
  {
    files: ["test/**/*.ts"],
    rules: {
      "max-lines": ["error", { max: 1200, skipBlankLines: true, skipComments: true }],
      "max-lines-per-function": "off",
      "max-params": ["error", { max: 10 }],
      complexity: ["error", { max: 20 }],
    },
  },
);
