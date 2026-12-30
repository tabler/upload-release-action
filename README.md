# Upload release to tabler.io

A GitHub Action that sends a release package to the product files store of
[tabler.io](https://tabler.io) and registers it as a download. Run it at the end of a
release workflow and the new version is in the store right away. The site adds it
disabled: customers get it once an admin enables it in the admin panel.

```yaml
jobs:
  release:
    runs-on: ubuntu-latest
    permissions:
      id-token: write # lets the action prove which repository it runs in
    steps:
      # ... build and publish ...
      - uses: tabler/upload-release-action@v1
        with:
          file: packages-zip/tabler-icons-*.zip
          product: icons
```

## Inputs

| Name | Required | Description |
|---|---|---|
| `file` | yes | Path to the ZIP file, or a pattern that matches exactly one file. |
| `product` | yes | Package id on tabler.io: `ui`, `icons`, `illustrations`, `emails`, `avatars`, `illustrations-free`, `emails-free`. |
| `version` | no | Version of the package (`1.6.1`). Read from the file name when omitted, so `tabler-1.6.1.zip` needs nothing. |
| `url` | no | Origin of the site. Defaults to `https://tabler.io`. |
| `token` | no | Static bearer token. Without it the action uses a GitHub OIDC token. |
| `audience` | no | Audience of the OIDC token. Defaults to `url`. |

## Outputs

| Name | Description |
|---|---|
| `pathname` | Where the file is in the store: `products/<product>/<version>/<file name>`. |
| `version` | The version the file was uploaded as. |
| `status` | `registered` when the file was added, `exists` when this version was already there. |

## What it does

1. Asks the site to register `products/<product>/<version>/<file name>`. If the file is
   already in the store the action stops here, so rerunning a failed release is safe.
2. Otherwise asks the site for a presigned URL and sends the file straight to the
   private Vercel Blob store, in parts. The bytes never pass through the site, so the
   file can be as large as the store allows (1 GB).
3. Asks the site to register the file again. The file is recorded disabled; once an
   admin enables it, the site serves it as the newest version of the package.

A version that is already in the store is never overwritten. To replace a broken
package, delete it in the admin panel and run the workflow again.

## Authentication

By default the action requests a [GitHub OIDC token](https://docs.github.com/en/actions/concepts/security/openid-connect)
with the audience `https://tabler.io` and sends it as `Authorization: Bearer <token>`.
The job needs `permissions: id-token: write`, and no secret has to be stored in the
repository. The site verifies the signature and decides by the claims of the token which package
a workflow may upload: the repository, the branch, the workflow file and the event
that started it. A token from any other workflow gets `403`.

Pass `token` to send a static secret instead:

```yaml
- uses: tabler/upload-release-action@v1
  with:
    file: dist/tabler-emails-3.1.0.zip
    product: emails
    token: ${{ secrets.TABLER_UPLOAD_TOKEN }}
```

## Endpoints the site provides

Both take `Authorization: Bearer <token>` and answer `401` with `{ "error": "…" }`
when the token is not accepted.

### `POST /api/product-files/register`

Request: `{ "pathname": "products/icons/3.40.0/tabler-icons-3.40.0.zip" }`

| Status | Body | Meaning |
|---|---|---|
| `200` | `{ "status": "registered" }` | The file is in the store and is now recorded. |
| `200` | `{ "status": "exists" }` | The file was already recorded. |
| `404` | `{ "status": "missing" }` | The store has no such file yet; the action uploads it. |
| `400` | `{ "status": "invalid", "error": "…" }` | The pathname or the file was rejected. |
| `403` | `{ "error": "…" }` | This repository may not upload this package. |

### `POST /api/product-files/upload`

The route `uploadPresigned` from `@vercel/blob/client` calls: it receives a
`blob.generate-presigned-url` event and answers with what `handleUploadPresigned`
returns, for one pathname, `application/zip` only, without overwriting.

## Development

```bash
pnpm install
```

```bash
pnpm run build
```

```bash
pnpm test
```

The runner executes `dist/index.cjs` from the repository, so commit it together with
the source. The tests run the built file against a fake site and a fake Blob API.
