# Achte darauf: Anmeldung für „latest“

Erfahrungen aus `ioBroker.sun-shading` (Dezember 2026, PR 7627 in `ioBroker/ioBroker.repositories`), aus der Prüfliste
der Reviewer (Checklist V3.5) und aus deren Berichten in anderen PRs. Durchgesehen am 29.12.2026 gegen das Gerüst.
Diese Datei enthält nichts Privates und darf ins Repo. Veröffentlichen, PR und Kommentare nur auf Tims Wort.

## Im Gerüst noch offen

- [x] **Übersetzungen:** Es gibt nur Englisch und Deutsch. Nötig sind alle elf Sprachen (en, de, ru, pt, nl, fr, it, es,
      pl, uk, zh-cn) in `admin/i18n`, `titleLang`, `desc` und `news`. `npm run translate` hilft, aber lies das Ergebnis:
      Bei sun-shading kam teils Unsinn heraus. Ein Text, der in anderen Sprachen gleich dem englischen ist, wird
      bemängelt; bei `titleLang` ist ein überall gleicher Name in Ordnung.
- [x] **README:** Englisch, mit Beschreibung, Einrichtung, States und **Link zum Hersteller** (Pflicht bei Adaptern für ein
      Gerät oder einen Dienst). Keine Installation von GitHub oder per `npm install`, keine Abschnitte für Entwickler.
      Changelog und Lizenz ans Ende. Deutsche Anleitung nach `docs/de/README.md`, eingetragen in `common.docs`.
- [x] **Icon:** Jetzt ein Platzhalter. Es muss ein eigenes sein, das Format muss zur Endung passen. Das Aqara-Logo ist eine
      Marke, also vorher klären.
- [x] **`dataSource`:** Steht auf `poll`. Prüfe am fertigen Adapter, ob das stimmt: Wer nur Szenen startet und nie einen
      Status abfragt, ist eher `assumption`. Falsche Werte hier waren auch bei uns ein Fund.
- [x] **Unit-Tests in der CI:** GitHub führt eigene Tests nur aus, wenn das Skript `test:unit` heißt. Hier heißt es `test:ts`
      und läuft damit nur vor dem Release (`npm test`). Entweder umbenennen oder bewusst so lassen.
- [x] **Quelltext:** Kein toter Code, keine ungenutzten Einstellungen in `native`, keine leeren Event-Handler.

## Beim Bauen: was Reviewer hier suchen werden

**Zugangsdaten**
- App Key, Access- und Refresh-Token und der Mail-Code dürfen nie ins Log, auch nicht über eine ausgegebene Anfrage oder
  Fehlermeldung. Am besten auch Mailadresse, App ID und Key ID nicht.
- Token nie im Klartext in einen State. In einem anderen PR war eine PIN im State ein Fund.
- Zugangsdaten in `native` gehören in `encryptedNative` und `protectedNative`. Schreibt der Adapter die Token in seine
  eigene Instanz (`system.adapter.…`), startet er dadurch neu, und die Reviewer fragen nach dem Grund. Einfacher ist ein
  eigenes Objekt, mit `this.encrypt()` verschlüsselt.

**Cloud-Zugriff**
- Jede Anfrage braucht ein Timeout.
- Nicht öfter als alle 10 s abfragen, nie zu festen Uhrzeiten. Nächsten Lauf mit `this.setTimeout` am Ende des
  vorigen starten, nicht mit `setInterval`.
- Einstellbare Zeiten auch im Code prüfen (größer 0, höchstens 2147483647 ms), nicht nur in der Oberfläche. Gilt auch für
  lange Timer zur Token-Erneuerung: 30 Tage sind schon zu viel für einen einzelnen Timer.
- `info.connection` muss den echten Stand zeigen, auch nach abgelaufenem Token.

**Objekte und States**
- Szene als Button: Rolle `button`, `type: boolean`, `read: false`, `write: true`. `read: true` war woanders ein Fund.
- ID aus der `sceneId` bilden, nicht aus dem Namen; der Name gehört in `common.name`. Namen können doppelt sein, sich ändern
  oder nur aus chinesischen Zeichen bestehen. IDs nur aus `A-Za-z0-9_-`, eindeutig ohne Rücksicht auf Groß/Klein.
- Alle Ebenen darüber anlegen, bevor der State kommt. Unter einem State darf nichts liegen, unter einem Channel kein Device.
- `extendObject` statt `setObject`. Verschwundene Szenen nur löschen, wenn `common.custom` leer ist, sonst behalten und im
  Log warnen. **Das war bei uns ein Fund.**
- **Eine Stelle nutzt bewusst `setObject`** (`writeResourceObject` in `src/main.ts`), der Prüfer meldet sie als S5054.
  Begründung für Reviewer: `extendObject` ergänzt nur. Beschreibt eine neue Version eine Ressource anders oder ändert
  Aqara ein Enum, blieben alte `common.states`, `min`, `max`, `unit` oder `desc` im Objekt stehen. Mit `null`
  überschreiben geht für wegfallende Schlüssel nicht: Der Controller vergleicht jeden Wert mit einem `min`/`max`, das
  nicht `undefined` ist, und `null` zählt dort als 0, also Warnungen im Log. Deshalb in genau diesem Fall `getObject`
  unmittelbar gefolgt von `setObject` mit dem fertigen Objekt; `common.custom` und alles Übrige bleibt, States und Werte
  werden nie gelöscht. Im dev-server geprüft am 29.12.2026.
- Eigene States nur bei `ack: false` verarbeiten und danach mit `ack: true` bestätigen, fremde nur bei `ack: true`.
- Rollen nur aus der offiziellen Liste (`stateroles.md` in `ioBroker/ioBroker.docs`), Einheiten nicht vergessen.

**Code**
- Kein `void` vor einem Promise ohne `.catch()`; auch `setState` innerhalb eines `catch` kann scheitern. **War ein Fund.**
- `onUnload` räumt alles auf und ruft `callback` auf jedem Weg auf. Kein `process.exit()`. Compact Mode ausprobieren.
- Logtexte, Objektnamen und IDs englisch. Deutsche Texte sind einer der häufigeren Funde.

## Reihenfolge bis zum PR

1. GitHub-Repo `ticaki/ioBroker.aqara-cloud` mit Beschreibung und **Topics**. Vorher prüfen, dass weder `HANDOFF.md` noch
   `config.json` oder `token.json` im Commit landen; auch keine echten Szenen-IDs in Tests.
2. npm: Den Namen `iobroker.aqara-cloud` gab es am 29.12.2026 noch nicht. Bei sun-shading kam die erste Version von Hand
   auf npm (Tims Konto), danach Trusted Publishing für `test-and-release.yml` eingerichtet; seitdem veröffentlicht GitHub.
3. Gleich danach `npm owner add bluefox iobroker.aqara-cloud`. Er muss die Einladung annehmen, das kann ein, zwei Tage dauern.
4. Prüfer laufen lassen: https://adapter-check.iobroker.in/ – Fehler (E) beheben. Bekannte Hinweise, die bei uns stehen
   blieben: W0062 und S0071 (wir nutzen absichtlich `@iobroker/ox-config`), W6020 (`CHANGELOG_OLD.md`), W4001 (noch nicht in
   latest, erledigt sich).
5. **Vorabprüfung vor dem PR machen**, nicht erst auf Aufforderung: Skill `review-adapter-for-io-broker` aus
   `iobroker-bot-orga/myClaude`. Funde beheben, dann Abschlussbericht erzeugen. Freiwillig, spart aber Runden.
6. **Erst beheben, dann veröffentlichen, dann PR.** Bei uns kamen die Korrekturen erst nach 0.2.1, deshalb passte der
   Bericht nicht zur Version auf npm.
7. **Objekt-Export** von einer laufenden, verbundenen Installation mit genau dieser Version. Anleitung: `OBJECTDUMP.md` in
   `ioBroker/ioBroker.repochecker`. Hier wichtig: „Do not export values of states“ anhaken und die Datei vorher
   durchlesen. Szenennamen verraten Räume und Gewohnheiten; nichts mit Token, Mail oder echten Szenennamen anhängen.
8. PR über iobroker.dev („ADD TO LATEST“) oder `npm run addToLatest -- --name aqara-cloud --type iot-systems` im Fork.

## Im PR

- Bericht als Text-Kommentar oder als `.md`-Datei anhängen, beides wird angenommen. Ein Bericht genügt, nicht einer je Commit.
- Neue Versionen darf man jederzeit veröffentlichen, der PR bleibt offen. `RE-CHECK!` als Kommentar startet den Prüfer neu.
- Labels wie „must be fixed“ kann nur ein Reviewer entfernen.
- Reviewer haben meist kein Aqara-Konto mit Entwicklerprojekt. Eine kurze Anleitung im README, wie man an App ID, Key ID und
  App Key kommt, hilft ihnen und den Nutzern.
