# Private shop in Studio Desktop

Studio 0.1.27 sources include the private shop in the ordinary desktop build. The previously published 0.1.27 tag predates this integration. Future builds from this branch keep the menu, native commands and account checks together. No second application or user-settable switch is required.

## Upgrades

On a provisioned Windows installation the private runtime lives under `%LOCALAPPDATA%\it.repertica.studio.shoplab\runtime-v1`. Its sibling `preview-v1` holds the isolated test archive, catalog, orders and settings. Neither directory belongs to the installer, application resources or the ordinary Studio archive backup. Leave these paths in place when replacing the executable. Back up the entire private profile separately with Studio closed and protect it as private data. Credentials stay in the OS vault.

The default installer does not provision the runtime. Never commit or bundle it, the account mapping, signing material, catalogs, customer information or database snapshots. Unprovisioned installations and the separate preview channel do not offer the shop. Installing Studio on another device alone does not grant access.

## Access and boundaries

The menu requires the unlocked primary local artist, a compatible archive binding, an authenticated online account matching the private manifest, and a current server authorization for that same session. Editable email and artist fields do not grant access. Logout, locking and switching invalidate access. The two local views cannot invoke archive commands. Only an explicit user selection copies public artwork fields and an image into the test archive.

The pinned manifest identifies the compatible runtime and account binding. The native bridge verifies the exact file set and digests before launching the local service. A missing or invalid package must fail closed. Keep the existing manifest digests and protocol for ordinary Studio upgrades. The current and immediately preceding packages can be checked together by also setting `REPERTICA_PREVIOUS_RUNTIME_PARENT` to a separate test directory. Keep assets separate from release artifacts.

Copying an artwork resolves its price with the same pricing rules as the source archive. Only the resulting amount is stored in the private copy. The artist must explicitly refresh a copy to pick up later price changes.

## Release checks

Run `npm run build`, `npm run test:unit` and `cargo test --locked --manifest-path src-tauri/Cargo.toml`. Release builds also run the access and packaging tests before preparing installers. In a private test environment with Studio closed, set both `REPERTICA_PRIVATE_SHOP_TEST_PACKAGE` and `REPERTICA_RUNTIME_PARENT` to an isolated parent of the provisioned runtime and run `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib studio_shop:: -- --include-ignored --test-threads=1`. Never use the live archive as a test database.

Verify an ordinary upgrade with a disposable profile. Check that the original account sees the previous preview catalog and can open both views. Confirm the menu stays absent without provisioning, for other accounts, on a locked profile and after sign-out. This bridge does not enable public sales or real payments.
