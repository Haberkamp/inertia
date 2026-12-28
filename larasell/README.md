# Larasell's Inertia fork

Inertia with a testing kit for running it without a server (`@inertiajs/react/testing`), published
as `@larasell-dev/inertia-core` and `@larasell-dev/inertia-react`. Apps install them under
Inertia's own names, so their imports stay `@inertiajs/*`:

```json
"@inertiajs/core": "npm:@larasell-dev/inertia-core@3.12.0-larasell.1",
"@inertiajs/react": "npm:@larasell-dev/inertia-react@3.12.0-larasell.1"
```

## Releasing

Versions are the Inertia version the fork is based on, then `-larasell.<n>`. Push a tag for one,
and the `Publish Larasell packages` workflow publishes both packages with provenance:

```sh
git tag v3.12.0-larasell.2 && git push origin v3.12.0-larasell.2
```

The packages keep upstream's `package.json`; `publish.mjs` renames them only while publishing, so
rebasing onto a new Inertia release brings no conflicts there. After a rebase onto 3.13.0, the next
version is `3.13.0-larasell.1`.

## Setup, once

1. Enable GitHub Actions for this repository (forks start with them off).
2. npm sets up trusted publishing per package, so publish the first version by hand:
   `npm login`, then `node larasell/publish.mjs 3.12.0-larasell.1`.
3. On npmjs.com, add this repository and `larasell-publish.yml` as the trusted publisher of both
   packages. Later releases need no token.
