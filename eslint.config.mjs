// ESLint: Convex recommended rules + the tenant rules of architecture.md §3.3 (layers 2 and 3),
// and the Next.js + React hooks rules for the app (app/, src/, proxy.ts).
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";
import convexPlugin from "@convex-dev/eslint-plugin";
import nextPlugin from "@next/eslint-plugin-next";
import reactHooks from "eslint-plugin-react-hooks";

const RAW_BUILDERS_MESSAGE =
  "Public functions must use tenantQuery / tenantMutation from convex/lib/tenant.ts (architecture.md §3.3).";

export default defineConfig([
  { ignores: ["node_modules/**", "convex/_generated/**", ".agents/**", ".claude/**", ".next/**", "next-env.d.ts"] },

  {
    files: ["**/*.ts", "**/*.mts", "**/*.tsx"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        projectService: { allowDefaultProject: ["vitest.config.mts"] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  ...convexPlugin.configs.recommended,

  // The Next.js app
  {
    files: ["app/**/*.{ts,tsx}", "src/**/*.{ts,tsx}", "proxy.ts"],
    plugins: { "@next/next": nextPlugin, "react-hooks": reactHooks },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs["core-web-vitals"].rules,
      ...reactHooks.configs.recommended.rules,
    },
  },

  // Tenant rule 1: no raw public `query` / `mutation` outside the tenant wrapper.
  {
    files: ["convex/**/*.ts"],
    ignores: ["convex/lib/tenant.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/_generated/server"],
              importNames: ["query", "mutation"],
              message: RAW_BUILDERS_MESSAGE,
            },
          ],
        },
      ],
    },
  },

  // Tenant rule 2: every read from a table goes through an index
  // (and on business tables, that index starts with companyId).
  {
    files: ["convex/**/*.ts"],
    ignores: ["convex/seed.ts"], // the seed clears whole tables on purpose
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.type='MemberExpression'][callee.property.name!=/^with(Search)?Index$/][callee.object.type='CallExpression'][callee.object.callee.type='MemberExpression'][callee.object.callee.property.name='query'][callee.object.callee.object.type='MemberExpression'][callee.object.callee.object.property.name='db']",
          message:
            "Read through .withIndex(...) right after ctx.db.query(...). On business tables the index must start with companyId (architecture.md §3.3).",
        },
        {
          selector:
            "ForOfStatement > CallExpression.right[callee.type='MemberExpression'][callee.property.name='query'][callee.object.type='MemberExpression'][callee.object.property.name='db']",
          message: "Iterate a query through .withIndex(...), not a whole table.",
        },
      ],
    },
  },
]);
