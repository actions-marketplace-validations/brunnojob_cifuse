# Publishing to npm

The package is prepared for publication under the unscoped name `cifuse`. Until the project maintainer publishes and verifies it, use the tagged GitHub command in the README.

## Before publishing

1. Use Node.js 22 or newer and run the full test suite: `npm test`.
2. Check exactly what will ship — only runtime files, the examples used by
   `--demo`, `README.md`, `README.pt-BR.md`, and `LICENSE` should be listed:

   ```sh
   npm pack --dry-run
   ```

   The `files` field in `package.json` enforces this (for example,
   `src/action.js` is used by the GitHub Action only and is excluded).
   There are no runtime dependencies and no API keys; keep it that way.
3. Bump `version` in `package.json` (and `package-lock.json`) and confirm
   `cifuse --version` reports the same value — the CLI reads it from
   `package.json` at runtime.

## Publish

```sh
npm whoami          # must show the account that owns the cifuse package
npm publish --access public
```

For a public package, provenance can be added when publishing from GitHub
Actions (`npm publish --provenance` with OIDC); it is not required for a
manual publish.

## After publishing

Confirm the registry version, repository and maintainers. From an empty directory, use a fresh npm cache for the first run (POSIX shell):

```sh
npm view cifuse version repository.url maintainers
cache_dir=$(mktemp -d)
time npm_config_cache="$cache_dir" npx --yes cifuse --demo
```

After that verification, update both READMEs to use the bare command. Confirm the GitHub release tag (for example `v0.4.0`) matches the npm
version so the registry and GitHub install paths stay in sync.
