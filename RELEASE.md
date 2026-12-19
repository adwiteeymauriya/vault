# Vault releases

## Preview image

Run **Actions → Publish Vault image → Run workflow** on main. The workflow builds Linux AMD64 and ARM64 and publishes `ghcr.io/adwiteeymauriya/vault:folders` and `sha-<full commit>`. It also saves a registry-verified AMD64 OCI archive for seven days. For private packages, sign in to GHCR with package read access before pulling.

## Versioned release

1. Set the same numeric version in package.json and app/Cargo.toml, refresh app/Cargo.lock and add a dated CHANGELOG.md heading.
2. Run **Release** manually to verify the source and inspect the verified-release and dopbase-oci artifacts. Manual release checks do not publish.
3. Push a matching numeric tag such as `0.2.6` on the verified commit. The release workflow checks the archives and publishes a GitHub Release, then packages the verified Linux binaries for GHCR. It uses the repository workflow token.
4. Verify the version tag and both architectures with `docker buildx imagetools inspect ghcr.io/adwiteeymauriya/vault:0.2.6`.

## CLI

After a versioned release, run the checked-in installer from this checkout on macOS or Linux.

```sh
bash scripts/release/install.sh adwiteeymauriya/vault
```

The installer checks the SHA-256 manifest and installs `dopbase` under `~/.local/bin`. For a manual preview, supply the extracted verified-release directory instead. Windows users can download the corresponding zip. No Cargo installation is needed for prebuilt binaries.
