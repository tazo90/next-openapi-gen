# Contributing to next-openapi-gen

Thank you for considering contributing to **next-openapi-gen**! 🎉

We welcome contributions from the community, whether it's:

- 🐛 Bug reports
- ✨ Feature requests
- 📝 Documentation improvements
- 🔧 Code contributions

## 📋 Table of Contents

- [Code of Conduct](#code-of-conduct)
- [Getting Started](#getting-started)
- [Commit Message Guidelines](#commit-message-guidelines)
- [Pull Request Process](#pull-request-process)
- [Development Setup](#development-setup)
- [Release Process](#release-process)

---

## Code of Conduct

Please be respectful and constructive in all interactions.

---

## Getting Started

### Requirements

- Node.js `>=24`
- Corepack with the repository-pinned pnpm version (`pnpm@12.27.0`)

### 1. Fork and Clone

```bash
# Fork the repository on GitHub, then:
git clone https://github.com/YOUR_USERNAME/next-openapi-gen.git
cd next-openapi-gen
```

### 2. Install Dependencies

```bash
corepack enable
pnpm install
```

Run workspace commands from the repository root. pnpm installs all packages and
example apps; Turborepo then schedules package dependencies and caches build
tasks.

Git hooks are installed automatically during `pnpm install` with `simple-git-hooks`.

- `pre-commit` runs `lint-staged`, which formats staged files with Oxfmt and lints staged JS/TS files with Oxlint
- `commit-msg` runs `commitlint`, which enforces Conventional Commits

### 3. Create a Branch

```bash
git checkout -b feat/my-feature
# or
git checkout -b fix/my-bugfix
```

---

## Commit Message Guidelines

We use **[Conventional Commits](https://www.conventionalcommits.org/)** format for commit messages. This helps us automatically generate changelogs and determine version bumps.

### Format

```text
<type>: <description>

[optional body]

[optional footer]
```

### Types

| Type        | Description             | Version Bump          | Example                              |
| ----------- | ----------------------- | --------------------- | ------------------------------------ |
| `feat:`     | New feature             | MINOR (0.8.0 → 0.9.0) | `feat: add Drizzle ORM support`      |
| `fix:`      | Bug fix                 | PATCH (0.8.0 → 0.8.1) | `fix: resolve type errors`           |
| `perf:`     | Performance improvement | PATCH                 | `perf: optimize schema processing`   |
| `docs:`     | Documentation only      | None                  | `docs: update README examples`       |
| `style:`    | Code formatting         | None                  | `style: fix indentation`             |
| `refactor:` | Code refactoring        | None                  | `refactor: simplify route processor` |
| `test:`     | Tests only              | None                  | `test: add unit tests for converter` |
| `build:`    | Build system changes    | None                  | `build: update tsconfig`             |
| `ci:`       | CI/CD changes           | None                  | `ci: add workflow`                   |
| `chore:`    | Maintenance tasks       | None                  | `chore: update dependencies`         |

### Breaking Changes

For breaking changes, add `!` after the type or include `BREAKING CHANGE:` in the footer:

```text
feat!: migrate to ESM modules

BREAKING CHANGE: CommonJS is no longer supported.
Node.js 16 is no longer supported, minimum version is now 18.0.0.
```

**Version bump:** MAJOR (0.8.0 → 1.0.0)

### Examples

✅ **Good commit messages**

```text
feat: add support for Drizzle ORM schemas
fix: resolve crash on dynamic routes
perf: improve OpenAPI generation speed by 40%
docs: add examples for Zod integration
refactor: simplify schema processor logic
test: add integration tests for route processor
```

❌ **Bad commit messages**

```text
added feature
fix
update
WIP
Fixed stuff
```

### Scope (Optional)

You can add a scope for more context:

```text
feat(drizzle): add support for Drizzle schemas
fix(types): resolve TypeScript errors in route processor
docs(readme): add installation instructions
```

---

## Pull Request Process

### 1. Ensure Your Code Quality

Before submitting a PR:

```bash
# Run the repo-wide format + lint checks
pnpm check

# Run dead-code and unused-dependency checks
pnpm knip

# Run tests
pnpm test

# Build the project
pnpm build

# Run the main local verification flow
pnpm verify
```

If you want to preview what the pre-commit hook will do before committing, run:

```bash
pnpm lint:staged
```

### 2. Update Documentation

- Update README.md if you added new features
- Add JSDoc comments for new functions/classes
- Update examples if needed

### 3. Create a Pull Request

**Important:** Your PR title must follow the Conventional Commits format!

#### ✅ Good PR Titles

```text
feat: add support for Drizzle ORM schemas
fix: resolve TypeScript type errors in route processor
docs: update README with new examples
```

#### ❌ Bad PR Titles

```text
Added drizzle support
Fixed bugs
Update
```

**Why?** We use **squash merge**, so your PR title becomes the commit message in the main branch.

### 4. PR Template

When you create a PR, a template will guide you through:

- Description of changes
- Type of change (bug fix, feature, etc.)
- Checklist

### 5. Review Process

- Maintainers will review your PR
- Address any feedback
- Once approved, your PR will be squashed and merged

---

## Development Setup

### Project Structure

```text
next-openapi-gen/
├── apps/                               # Next.js, TanStack, and React Router examples
├── packages/
│   ├── openapi-core/                   # Generator, config, routes, and schemas
│   ├── openapi-cli/                    # Command implementation
│   ├── openapi-init/                   # Init flow and docs UI templates
│   ├── openapi-framework-next/         # Next.js adapter
│   ├── openapi-framework-tanstack/     # TanStack/Vite adapter
│   ├── openapi-framework-react-router/ # React Router adapter
│   ├── openapi-arazzo/                 # Arazzo emitter
│   ├── openapi-overlay/                # Overlay emitter
│   ├── next-openapi-gen/               # Public compatibility facade and binary
│   ├── next-config/                    # Shared example-app config
│   └── *-config/                       # Shared TypeScript and Oxc configs
├── tests/
│   ├── unit/                           # Isolated Vitest coverage
│   ├── integration/                    # Project-style generator coverage
│   ├── e2e/                            # Playwright example-app matrix
│   └── fixtures/                       # Checked-in project fixtures
└── turbo.json
```

### Build System

```bash
# Build the workspace with Turborepo
pnpm build

# Build internal packages without example apps
pnpm build:packages

# Build the public package and all of its workspace dependencies
pnpm exec turbo run build --filter=next-openapi-gen...

# Run all package type checks through project references
pnpm typecheck:packages
```

### Editor Setup

This repository commits workspace defaults in `.vscode/` so contributors and
agents use the same TypeScript SDK and Oxc formatter in VS Code or Cursor.

- Install the recommended `oxc.oxc-vscode` extension
- Use the workspace TypeScript version when prompted
- Run checks through the root `package.json` scripts; the repository does not
  define custom VS Code tasks

### Testing

```bash
# Run all workspace tests
pnpm test

# Run only the unit suite
pnpm test:unit

# Run only the integration suite
pnpm test:integration

# Watch or inspect the Vitest suites
pnpm test:watch

# Coverage report for unit + integration tests
pnpm test:coverage

# Run the full Playwright example-app matrix
pnpm test:e2e

# Run one app's E2E project
pnpm test:e2e:next-app-zod
```

### Knip

```bash
# Full local report
pnpm knip

# Compact CI-style report
pnpm knip:ci
```

Use Knip findings to remove real unused files, exports, and dependencies first. Only add a targeted exception in `knip.mts` when a file is intentionally discovered indirectly, such as published UI templates, test fixtures, or example-app schema inputs scanned by the generator.

### Local Testing

To test the CLI locally inside this workspace:

```bash
# Install dependencies and build the workspace
pnpm install
pnpm build

# Run an example app against the workspace package
cd apps/next-app-zod
pnpm exec openapi-gen generate
pnpm dev
```

To test the CLI in another local project:

```bash
# From the repository root
pnpm build
pnpm link --global

# In another Next.js project
cd /path/to/your/nextjs/app
pnpm link --global next-openapi-gen
openapi-gen init
openapi-gen generate

# Unlink when done
pnpm unlink --global next-openapi-gen
```

---

## Release Process

**Note:** Only maintainers can create releases.

### For Maintainers

Releases are automated with
[release-please](https://github.com/googleapis/release-please) in
`.github/workflows/release.yml`.

1. Every push to `main` updates an open **release PR** (`chore: release vX.Y.Z`).
   It bumps the version in `packages/next-openapi-gen/package.json` (and the
   root `package.json`) and adds the new `CHANGELOG.md` section, both derived
   from the Conventional Commits merged since the last release.
2. Merging the release PR tags `vX.Y.Z`, creates the GitHub release, and
   publishes `next-openapi-gen` to npm with provenance.

Publishing uses npm
[trusted publishing](https://docs.npmjs.com/trusted-publishers) (OIDC), so no
npm token is stored in the repository. `scripts/publish.mjs` force-builds the
public package, strips workspace-only development dependencies from the
temporary package metadata, copies the root README, packs and publishes the
tarball, and restores the working files.

Configuration lives in `release-please-config.json` (changelog sections, tag
format) and `.release-please-manifest.json` (the last released version). To
force a specific version, add a `Release-As: X.Y.Z` footer to a commit on
`main`.

#### Version Bump Guidelines

release-please picks the bump from commit types since the last release:

- **MAJOR (1.0.0):** Breaking changes (`feat!:`, `fix!:`, or `BREAKING CHANGE:` in commits)
- **MINOR (0.9.0):** New features (`feat:`)
- **PATCH (0.8.1):** Bug fixes (`fix:`, `perf:`)

---

## Questions?

- 💬 Open a [Discussion](https://github.com/tazo90/next-openapi-gen/discussions)
- 🐛 Report bugs via [Issues](https://github.com/tazo90/next-openapi-gen/issues)
- 📧 Contact maintainer: Mariusz Winnik

---

## License

By contributing, you agree that your contributions will be licensed under the MIT License.

Thank you for making **next-openapi-gen** better! 🚀
