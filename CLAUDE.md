# CLAUDE.md

`ioBroker.aqara-cloud` shows the devices of the Aqara cloud with their values, starts scenes and switches automations
on and off, through the Aqara Open API v3. It began with one need: the FP2 presence sensor can only be reset through the
cloud, there is no local way.

- State: first working version. `src/lib/aqara-api.ts` talks to the cloud, `src/lib/resources.ts` turns resources into
  states, `src/main.ts` does login, polling, objects and commands. Verified live at the EU server: login by mail code,
  token renewal (the old access and refresh token are invalid at once), devices, values, writing, starting a scene.
  Not verified: automations (the test account has none), other regions, the limits of the cloud.
- Tooling, `.vscode` and `.github` come from `~/ioBroker.sun-shading`; there is no `src-admin` here.
- Roles follow `stateroles.md` of `ioBroker/ioBroker.docs`: check every new role there, settings get `.setting`.
- `tools/aqara-test.ts` is a working reference for signature, login and scenes. It reads `config.json` / `token.json`
  next to itself; both are ignored by git. Never commit credentials, tokens or scene ids of a user.
- Commit and push only when the author asks for it.
- Commit messages carry no `Co-Authored-By` line and no other attribution of an AI tool.
