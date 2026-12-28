# TicketKeeper (票夹管家)

[简体中文](./README.md) | [English](./README.en.md)

<p align="center">
  <img src="./release-assets/v1.0.14/app-icon.png" alt="TicketKeeper app icon" width="96" height="96" />
</p>

> Version: 1.0.17 (`versionCode 18`)
> Application ID: `site.foxzzz.piaoju`
> Current release target: Android 7.0 (API 24) or newer, `arm64-v8a`, signed Release APK
> Repository: [CNB](https://cnb.cool/foxzzz.site/piaojuguanjia) is the source of truth; GitHub is an automatically synced mirror. Open commits, branches and PRs on CNB.

TicketKeeper is a local-first personal ticket and receipt manager for Android. Capture or import ticket images, organize them on the device, use on-device OCR, manage tags and collections, search your archive, recover deleted tickets, create encrypted backups, and export A4 PDFs. Business data stays on the device by default; the app does not require an account or a project-operated cloud service.

Simplified Chinese, Traditional Chinese, and English are included in one APK and can follow the system language. Separate language packages are not required.

- **Android**: the primary delivery and regression-testing platform. The signed 1.0.14 APK is published in GitHub Releases.
- **Web**: `expo export --platform web` is used for preview and build verification. The browser cannot replace the Android local ticket and image repository.
- **iOS**: Expo configuration is retained, but native iOS is not part of the current 1.0.14 acceptance scope.
- **On-device large language models**: the product does not bundle an on-device text LLM or on-device multimodal LLM. Local image recognition uses OCR only; cloud multimodal recognition is user-configured and confirmed request by request.

## Screenshots

These are real Android screenshots. The captures show the Simplified Chinese UI; Traditional Chinese and English ship in the same APK and follow the system language. They were captured on 1.0.13; real-device captures of the 1.0.14 visual refresh (unified accent color, cards, and empty states) are still pending.

<p align="center">
  <img src="./release-assets/v1.0.13/screenshots/banner.png" alt="TicketKeeper overview" width="100%" />
</p>

| Home · ticket list | Ticket detail · AI summary | New ticket |
| --- | --- | --- |
| <img src="./release-assets/v1.0.13/screenshots/01-home-list.png" alt="Home ticket list" width="240" /> | <img src="./release-assets/v1.0.13/screenshots/02-ticket-detail.png" alt="Ticket detail with AI summary" width="240" /> | <img src="./release-assets/v1.0.13/screenshots/03-new-ticket.png" alt="New ticket form" width="240" /> |

| Edge correction | Tags | Collections |
| --- | --- | --- |
| <img src="./release-assets/v1.0.13/screenshots/04-edge-correction.png" alt="Ticket edge correction" width="240" /> | <img src="./release-assets/v1.0.13/screenshots/05-tags.png" alt="Tag management" width="240" /> | <img src="./release-assets/v1.0.13/screenshots/06-collections.png" alt="Collection management" width="240" /> |

| Search · full-text | Settings · theme and language |
| --- | --- |
| <img src="./release-assets/v1.0.13/screenshots/07-search.png" alt="Full-text search" width="240" /> | <img src="./release-assets/v1.0.13/screenshots/09-settings.png" alt="Settings with theme and language" width="240" /> |

## Table of contents

1. [Screenshots](#screenshots)
2. [Core features](#core-features)
3. [Recognition capabilities and data boundaries](#recognition-capabilities-and-data-boundaries)
4. [Cloud multimodal recognition flow](#cloud-multimodal-recognition-flow)
5. [Technology stack and architecture](#technology-stack-and-architecture)
6. [Requirements](#requirements)
7. [Local development](#local-development)
8. [Verification and CI](#verification-and-ci)
9. [Android release build](#android-release-build)
10. [1.0.14 release artifacts](#1014-release-artifacts)
11. [Project layout](#project-layout)
12. [Privacy and security design](#privacy-and-security-design)
13. [FAQ](#faq)
14. [Documentation index](#documentation-index)
15. [Legacy cloud compatibility layer](#legacy-cloud-compatibility-layer)
16. [License](#license)

## Core features

### Ticket capture and image editing

- Capture a ticket with the camera or select images from the system photo library.
- Associate multiple images with one ticket. Cloud multimodal recognition accepts 1–9 images belonging to the same ticket.
- Crop, rotate, perspective-correct, and enhance images with adjustable intensity and original-image comparison.
- Keep ticket records and images in local device storage, subject to the ticket lifecycle.

### OCR and intelligent organization

- Use Google ML Kit on Android for offline Chinese and Latin text recognition without a project cloud service.
- Configure an OpenAI-compatible text LLM to turn OCR and form text into title, summary, tag, and other organization suggestions.
- Optionally enable cloud multimodal recognition. An image-capable model can read ticket images directly, and the main recognition flow no longer runs local OCR first.
- Merge model results into the form without silently replacing values the user has already entered.

### Tags, collections, and search

- Create, rename, delete, merge, and select multiple tags.
- Use collections to group related tickets. Deleting a collection does not delete its tickets.
- Normalize tag names before persistence by removing empty values, trimming whitespace, and eliminating duplicates.
- Search titles, summaries, notes, OCR text, tags, and collection names.
- Use a SQLite shadow index to speed up queries over persisted data. JSON remains authoritative, and SQLite failures degrade gracefully.

### Privacy box

- Encrypt private ticket files with AES-256-GCM authenticated encryption.
- Store privacy passwords and derived keys in secure device storage instead of ordinary settings or plaintext backup data.
- Expire unlock sessions automatically and lock/clear decrypted caches when the app moves to the background.
- Keep private tickets out of the normal home, search, and bulk lists by default.
- Mask plaintext indexes immediately if public-to-private conversion fails; repair conflicting privacy flags and clean stale caches during startup.
- Provide no project-server password reset. If the privacy password is lost, locally encrypted private tickets cannot be recovered.

### Trash, encrypted backup, and PDF export

- Soft-delete tickets into a trash that retains them for 30 days; restore or permanently delete them earlier.
- Export selected tickets as encrypted `.ticketbackup` packages and upload them to user-configured WebDAV.
- Serialize backup export, backup reading, restore writes, and WebDAV upload with one global exclusive lock. Other app operations are blocked while an operation is running, preventing backup and restore work from racing with ticket, tag, or collection writes.
- Use a settlement journal, quota checks, and precise rollback to reduce incomplete-restore risk.
- Export A4 PDFs with selectable images, ticket information, OCR text, summaries, and notes, plus smart layout, ID-card front/back layout, and margin presets.
- Remember that exported PDFs are not encrypted; choose the receiving app deliberately.

## Recognition capabilities and data boundaries

| Capability | Default | Network upload | Content sent or processed | Important limits |
|---|---|---|---|---|
| On-device OCR | Available on Android | No | Images are processed on the device | Images longer than 1600 px on their longest edge are resized before recognition; output can be edited |
| Cloud multimodal recognition | Off | Only after the feature is enabled and each request is confirmed | Ticket images and existing form text | Requires a cloud model capable of image input; disabled for private tickets |
| Text-LLM organization | Requires configuration and enablement | Sent to the user-configured endpoint after confirmation | OCR text and form text | Does not send ticket images; disabled for private tickets |
| WebDAV backup | Requires configuration | Uploads an encrypted backup package after user action | Tickets, images, metadata, and integrity data | The backup password is not part of the upload data and cannot be recovered by the project |
| A4 PDF export | Generated locally | Exporting alone does not upload | Content selected by the user | The PDF is unencrypted; sharing destination is chosen by the user |

Cloud multimodal recognition and text-only LLM organization are separate authorizations. A cloud multimodal model must support image input. A text-only model may return `400`, `404`, or `422`; the app maps those responses to a compatibility message.

Ticket images are never synchronized automatically by the project. All endpoints, model names, and credentials are configured by the user, and the provider's own privacy policy, retention rules, and pricing apply to requests sent to it.

## Cloud multimodal recognition flow

1. Select 1–9 images belonging to one ticket on the add/edit screen.
2. Enable both the LLM service and “Enable cloud multimodal recognition” in Settings.
3. Tap cloud recognition. The app shows the image count, endpoint host, and model name.
4. Canceling performs no upload and does not fall back to local OCR automatically. Selecting “Allow and recognize” sends the request.
5. Images are re-encoded as JPEG, limited to a 2568-pixel longest edge, 3 MiB per image, and 8 MiB total per request.
6. Re-encoding attempts to remove EXIF and other source-image metadata. Temporary files are cleaned after success, failure, or cancellation.
7. Existing title, summary, location, notes, tags, and known collection names are sent as context. Raw local file paths are not sent.
8. The response is validated strictly as JSON, including date format, control characters, field length limits, and existing-collection matching. Uncertain values should be null and surfaced for review.
9. Results fill blank fields and generate tag suggestions without replacing already-populated fields. Verify amounts, dates, and identifiers against the original images.
10. The request has a 120-second timeout. Timeout or cancellation aborts recognition and releases loading state.

When cloud multimodal recognition is enabled, the main flow calls the configured image model directly and does not run local OCR first. Choose “Use local OCR” explicitly, or disable the multimodal switch, when offline recognition is preferred.

## Technology stack and architecture

### Client

- Expo SDK 54 (`expo@54.0.33`)
- React Native 0.81.5
- React 19.1 and TypeScript 5.8
- Expo Router 6 file-based navigation
- React Native Reanimated 4, Gesture Handler, Safe Area, and Toast
- `expo-file-system` (legacy) plus JSON indexes as the authoritative local store
- `expo-sqlite` as a per-owner shadow index
- `expo-secure-store` for passwords, API keys, and sensitive credentials
- `@noble/ciphers` and `@noble/hashes` for pure-JS authenticated encryption and key derivation
- `rn-mlkit-ocr` for on-device Android Chinese and Latin OCR
- Static translations in `client/i18n` for Simplified Chinese, Traditional Chinese, and English

### Data flow

```text
Screens / components
  -> UnifiedStorageService (facade)
  -> LocalTicketService (tickets, tags, collections, settings, files)
  -> JSON records and image files (authoritative storage)
  -> SQLite shadow index (degradable)

Recognition request
  -> on-device OCR or user-configured cloud multimodal service
  -> strict parsing and sanitization
  -> form merge / tag suggestions
  -> local persistence

Backup and restore
  -> global exclusive operation lock
  -> encrypted backup package / WebDAV
  -> validation, transactional restore, journal settlement, rollback
```

SQLite synchronization runs only after JSON persistence succeeds. A SQLite failure does not corrupt the authoritative JSON store or change the backup format. Sensitive credentials stay out of ordinary `settings.json`, and external LLM or WebDAV requests occur only after explicit configuration and user confirmation.

## Requirements

| Dependency | Recommended version | Purpose |
|---|---|---|
| Node.js | 20.19 or newer; 20 LTS recommended | Expo, Metro, Jest, and scripts |
| pnpm | 9; project pins `pnpm@9.0.0` | monorepo dependency management |
| Expo CLI | Installed with Expo SDK 54 | Development, build, and web export |
| JDK | 17 or another compatible newer LTS; the local 1.0.14 build used JDK 21 | Android Gradle build |
| Android SDK | platform-tools and required build components installed, with `ANDROID_HOME` set | Android debug/release builds and device acceptance |

Everyday local-first app development does not require PostgreSQL, Docker, object storage, or the project backend.

## Local development

```bash
# Install workspace dependencies from the repository root
pnpm install --frozen-lockfile

# Start the Expo development server for Android / iOS
pnpm dev

# Start the Web preview only
pnpm --dir client start:web

# Produce a static Web bundle
pnpm --dir client export:web
```

The repository is a pnpm workspace. Expo SDK 54 discovers the monorepo root, while `client/metro.config.js` preserves the React Native resolution required by the OCR module. Do not override `watchFolders` or `nodeModulesPaths`, and do not set `EXPO_NO_METRO_WORKSPACE_ROOT=1`; either can break pnpm dependency resolution.

Installing dependencies does not modify the Android Manifest automatically. Before a native Android build, run this explicitly:

```bash
pnpm --dir client prepare-native-ocr
```

## Verification and CI

Run at least the following before submission:

```bash
pnpm --dir client typecheck
pnpm --dir client test -- --runInBand
pnpm --dir client lint
pnpm --dir client export:web
git diff --check
```

The server (`server/`) is **not enabled** in the personal edition: with `SYNC_MODE` defaulting to `local` it only exposes health checks, and the client never calls `/api/v1/*`. It is kept as the full implementation reserved for a future cloud edition (12 route groups, multi-tenant, object-storage lifecycle) and stays green through CI typecheck / build / test; see section 9 of [DEVELOPMENT_REPORT](./DEVELOPMENT_REPORT.md). `app/login` is not dead code either — it redirects the legacy `/login` deep link and will become the real sign-in screen once accounts return.

Run them separately when needed:

```bash
pnpm --dir server typecheck
pnpm --dir server build
pnpm --dir server test
```

[GitHub Actions (`.github/workflows/ci.yml`)](./.github/workflows/ci.yml) runs on pushes and pull requests:

- `pnpm install --frozen-lockfile`
- Client type checking, unit tests, and ESLint
- Server type checking, build, and tests
- Android Release packaging with a disposable CI certificate to validate the signing path without producing a distributable APK
- Server Dockerfile build verification

The 1.0.14 regression baseline is 42 test suites and 340 tests. Coverage includes translation completeness, cloud-vision confirmation and cancellation, image budgets, strict result validation, local OCR, backup/restore locking, privacy storage, SQLite shadow indexing, and PDF routes. Real-device network and low-storage scenarios still require manual acceptance before publication.

## Android release build

### Normal release build

```bash
pnpm --dir client prepare-native-ocr

cd client/android
export JAVA_HOME=/absolute/path/to/jdk
export ANDROID_HOME=/absolute/path/to/android-sdk

NODE_ENV=production ./gradlew :app:assembleRelease \
  --no-daemon \
  --max-workers=1
```

### After native configuration changes

After changing the app name, icon, splash image, permissions, or native plugins in `client/app.config.ts`, regenerate the native project:

```bash
cd client
CI=1 npx expo prebuild -p android --no-install
pnpm prepare-native-ocr
```

Native resources are produced by prebuild. Editing the configuration file alone does not update an existing native directory.

### Production signing properties

The repository never contains production signing passwords. Supply the following properties through `~/.gradle/gradle.properties`, or inject them temporarily into one build command:

```properties
android.releaseKeystoreFile=keystore/ticketkeeper-release.keystore
android.releaseKeystoreStorePassword=<store only in a protected local environment>
android.releaseKeystoreKeyAlias=ticketkeeper
android.releaseKeystoreKeyPassword=<store only in a protected local environment>
```

Relative keystore paths are resolved from `client/android/`. Keep the keystore inside the ignored `client/android/keystore/` directory; never commit it or paste its passwords into Issues, logs, chat messages, or repository files. Command-line injection can briefly expose arguments through the process list, so production releases should prefer protected Gradle properties or a secret manager.

If any signing property or keystore file is missing, `assembleRelease` fails instead of falling back to the debug keystore. The build also validates the certificate SHA-256 fingerprint:

- Production certificate: `886ba550abca4d06ca7750e65d5a020ec7e7762bcbe97fbd7f889256997281e9`
- Disposable CI certificate: override with `android.releaseCertificateSha256` only to exercise packaging
- After an app-store launch, the release keystore cannot be replaced casually; retain it and its credentials securely

Output:

```text
client/android/app/build/outputs/apk/release/app-release.apk
```

After building, verify at least:

```bash
aapt2 dump badging app-release.apk
apksigner verify --print-certs app-release.apk
sha256sum app-release.apk
```

Check that `minSdkVersion`, `targetSdkVersion`, ABI, `versionName`, `versionCode`, and the certificate match the intended release.

## 1.0.14 release artifacts

Public download: [GitHub Release v1.0.14](https://github.com/babydu/piaojuguanjia-done/releases/tag/v1.0.14)

| Item | Value |
|---|---|
| Version | `1.0.17` |
| `versionCode` | `18` |
| Application ID | `site.foxzzz.piaoju` |
| System requirement | Android 7.0 (API 24) or newer |
| ABI | `arm64-v8a` |
| APK SHA-256 | `3cdcaab03f720e3405efbb84486edc6cce213b3ea28575bb0df6a9f2e7635acc` |
| Release certificate SHA-256 | `886ba550abca4d06ca7750e65d5a020ec7e7762bcbe97fbd7f889256997281e9` |

The installer asset, bilingual release notes, and app icon are stored in [`release-assets/v1.0.14/`](./release-assets/v1.0.14/). The documentation does not present mockups as real device screenshots.

## Project layout

```text
.
├── client/
│   ├── app/                     Expo Router route shells
│   ├── screens/                 Home, ticket, settings, privacy, backup, and PDF screens
│   ├── components/              Shared UI components and the image editor
│   ├── contexts/                Application contexts
│   ├── hooks/                   Theme, routing, and interaction hooks
│   ├── i18n/                    Simplified Chinese, Traditional Chinese, and English dictionaries
│   ├── services/
│   │   ├── local-storage/       Local data, settings, and SQLite shadow index
│   │   ├── backup/              Encrypted backup, WebDAV, and restore validation
│   │   ├── security/            Private encryption, credentials, and sessions
│   │   ├── ai/                  Local OCR, text LLM, and cloud multimodal recognition
│   │   ├── image/               Android perspective-correction and image wrappers
│   │   └── pdf/                 A4 PDF generation and sharing
│   ├── plugins/                 Android ML Kit OCR Expo config plugin
│   ├── scripts/                 Native OCR patch preparation
│   └── android/                 Prebuilt Android native project
├── server/                      Legacy cloud compatibility layer, not required by the personal app
├── publish/                     Store/legal pages and listing assets
├── release-assets/              Version icons, release notes, and published artifacts
├── DEVELOPMENT.md               Developer commands and build guidance
├── DEVELOPMENT_REPORT.md        Architecture, review findings, and roadmap
├── USER_GUIDE.md                End-user guide
├── README.md                    中文产品与开发者文档
└── DEPLOY.md                    Legacy cloud Docker deployment notes
```

## Privacy and security design

### Local-first storage

Tickets, images, tags, collections, non-sensitive settings, and ordinary app state are written to the device by default. The personal edition has no account system, mandatory cloud synchronization, or project-operated analytics backend. Web export is not the authoritative data location.

### User-controlled external services

- On-device OCR processes images locally and does not upload them.
- Text-LLM organization sends OCR/form text, not images, after configuration and confirmation.
- Cloud multimodal recognition is disabled by default and requires confirmation for every request before images are sent.
- WebDAV uploads only the encrypted backup package generated for the selected scope; it does not continuously synchronize data.
- PDF export creates an unencrypted file and leaves destination selection to the system share sheet.

### Credential protection

WebDAV passwords, LLM API keys, privacy passwords, private keys, and security-store credentials use `expo-secure-store`. They must not be written to ordinary settings, logs, test snapshots, or Git history.

### Private-ticket boundaries

Private tickets cannot be sent to text LLMs or cloud multimodal services. They can use on-device local OCR only. Turning a ticket private blocks later cloud requests, and backup/privacy conversions also mask plaintext data and clean related caches.

### Backup and restore boundaries

Backup and restore pause other app operations and serialize writes to tickets, tags, and collections. A backup password must contain at least 8 characters; leaving it empty produces an unencrypted package and is not recommended. The project cannot recover a lost backup password.

Backups produced by the newer native Android app may not be readable by an older app, while newer versions can read older backups. Keep a legacy-compatible backup before migrating across incompatible versions.

## FAQ

### Why is the local OCR button still available when cloud vision is enabled?

It is a deliberate escape hatch. The primary recognition action uses the configured cloud image model, while “Use local OCR” lets you explicitly choose on-device recognition when network access is unavailable, provider costs are a concern, or you prefer not to upload the ticket.

### Why can't a text-only model use cloud multimodal recognition?

Multimodal requests include `image_url` content. A model that accepts only text will reject the request or return an unusable response, so an image-capable model compatible with OpenAI-style Chat Completions content parts is required.

### Will cloud recognition overwrite values I already entered?

Existing non-empty fields are not replaced directly. Cloud results fill blank fields, add tag suggestions, and report uncertain values. Amounts, dates, and identifiers should still be checked against the original images.

### What happens if I forget the privacy-box or backup password?

Neither password can be recovered through the project service. Use your local hint to recover access or restore data from another still-readable device backup. Store recovery information separately and securely going forward.

### Why is the Web version limited?

Web export validates pages, routing, and bundling. The browser does not provide the complete Android local image repository, on-device OCR, and other native capabilities. Use the Android release build for normal personal data.

### Can I connect the app to my own cloud?

The personal edition does not require it. `server/` is a legacy compatibility layer. With the default `SYNC_MODE=local`, only a health endpoint is exposed. Database, object storage, and legacy routes are enabled only after `SYNC_MODE=cloud` and the administrator's own PostgreSQL, S3-compatible storage, and credential setup.

## Documentation index

| Document | Contents |
|---|---|
| [中文 README](./README.md) | Complete Chinese product, architecture, development, and release documentation |
| [DEVELOPMENT.md](./DEVELOPMENT.md) | Environment, commands, navigation, conventions, and build flow |
| [DEVELOPMENT_REPORT.md](./DEVELOPMENT_REPORT.md) | Full architecture, feature inventory, review findings, and roadmap |
| [USER_GUIDE.md](./USER_GUIDE.md) | End-user guide |
| [1.0.14 Release Notes](./release-assets/v1.0.14/RELEASE_NOTES.md) | Current bilingual release notes, APK digest, and installation details |
| [1.0.13 Release Notes](./release-assets/v1.0.13/RELEASE_NOTES.md) | Previous release notes (screenshots predate the visual refresh) |
| [1.0.10 Release Notes](./release-assets/v1.0.10/RELEASE_NOTES.md) | PDF sharing and backup-hardening release notes |
| [DEPLOY.md](./DEPLOY.md) | Legacy cloud Docker deployment guide; not required by the personal app |

## Legacy cloud compatibility layer

`server/`, `docker-compose.yml`, `nginx/`, and `init-db/` remain from the earlier cloud architecture and are optional compatibility code. Personal-app development, builds, and runtime do not depend on them.

Server behavior is controlled by `SYNC_MODE`:

- `local` (default): expose only the health check.
- `cloud`: enable database, object storage, and legacy business routes after the administrator supplies PostgreSQL, S3-compatible storage, and service credentials.

Maintain the legacy server with its own type-check, test, build, and Docker verification; do not treat those components as required personal-app dependencies.

## License

MIT
