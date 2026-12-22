# Repository Conventions — 崇元福利社智慧核

1. **Always keep the User Manual (`public/guide.html`) in sync**:
   - Whenever a new feature is added or an existing workflow changes, update the corresponding section (and inline SVG diagram if helpful) in `public/guide.html`, and prepend an entry to `#sec-changelog`.
2. **Always use SemVer (`MAJOR.MINOR.PATCH`) consistently across all 5 files**:
   - `package.json` (`version`)
   - `public/version.json` (`version`, `releasedAt`)
   - `public/service-worker.js` (`APP_VERSION`)
   - `public/index.html` (`APP_VERSION` & `[data-app-version-label]`)
   - `public/guide.html` (`.ver-pill` & changelog)
3. **App naming**: Always use **`崇元福利社智慧核`** (no `系統` suffix).
4. **Terminology**: Always use **`銷售`** (not `銷貨`).
5. **Security**: Delegate `firestore.rules` changes to `firestore-rules-author`, validate with `--dry-run`, and never commit secrets.
