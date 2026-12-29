# SL Multitasker

## Every update

The app updates itself from `main`, and shows people a **What's new** window the first time they open it afterwards.
So a change that people will notice, including one in the launcher, needs an entry in the same push:

1. Add it at the top of `webui/studio-changelog.js`. The steps and a template are at the top of that file. Write for the people who use the app: what they can do now and where, in one or two short sentences.
2. Raise the version in `webui/index.html`, in the `sl-ui-version` meta tag and in the `?v=` of `studio-styles.css`. It must equal the new entry's version.
3. If a tab or a main control was added, moved or removed, update `TOUR` in `webui/studio-guide.js` and `TIPS` in `webui/studio-buddy.js`. Never state what a PC can run as fixed text: use the facts those files get.
4. Update the parts of `README.md` that the change affects, and only those.
5. If `desktop/` changed, raise `version` in `desktop/Cargo.toml` and in `desktop/Cargo.lock`. On `main`, that makes GitHub build, try and publish a new installer (`.github/workflows/windows-app.yml`), and installed apps offer it. Never edit `desktop/release.json` by hand. The Windows app runs `start-llama.ps1 -app` and reads its `@@` lines, so keep those working.
6. Run `npm run lint` and `npm test`. The tests fail when the version has no entry, or when the guide points at something that isn't in the page.
