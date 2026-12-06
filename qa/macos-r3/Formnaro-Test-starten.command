#!/bin/bash
set -u
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
cd "$(dirname "$0")" || exit 1
kit="$PWD"
archive="Formnaro-v0.157.1-r3-macOS-arm64.zip"
expected=b443842a37e72303bfc1ea744adabd9b4a15eacbc17f60d85472af32767baed0
url="https://github.com/andyy909/Formnaro-cad/releases/download/v0.157.1-macos-r3/$archive"
dialog() {
  /usr/bin/osascript - "$1" "$2" <<'OSA'
on run argv
    set msg to item 1 of argv
    set buttonsText to item 2 of argv
    if buttonsText is "download" then
        set choices to {"Abbrechen", "Herunterladen"}
    else if buttonsText is "start" then
        set choices to {"Abbrechen", "Nur automatisch", "Komplett"}
    else if buttonsText is "delivery" then
        set choices to {"Anders schicken", "Per Mail schicken"}
    else
        set choices to {"OK"}
    end if
    tell current application
        activate
        set reply to display dialog msg with title "Formnaro Mac-Test" buttons choices default button (last item of choices)
    end tell
    return button returned of reply
end run
OSA
}

mkdir -p "$HOME/Downloads" || exit 1
stamp="$(date '+%Y-%m-%d_%H-%M-%S')"
report_dir="$(mktemp -d "$HOME/Downloads/Formnaro-Testbericht-$stamp.XXXXXX")" || exit 1
final_zip="$report_dir.zip"
scratch="$(mktemp -d "${TMPDIR:-/tmp}/formnaro-mac-test.XXXXXX")" || exit 1
runner_pid=""
complete=0

finish() {
  if [ "$complete" = 1 ]; then return; fi
  complete=1
  if [ ! -f "$report_dir/Bericht.html" ]; then
    printf '%s\n' 'Der Test konnte nicht vollständig gestartet werden. Einzelheiten stehen in Startprotokoll.txt.' > "$report_dir/Ergebnis.txt"
  fi
  if ! /usr/bin/ditto -c -k --keepParent "$report_dir" "$final_zip.tmp" ||
     ! mv -f "$final_zip.tmp" "$final_zip"; then
    rm -f "$final_zip.tmp"
    /usr/bin/open -R "$report_dir" || true
    rm -rf "$scratch"
    return 1
  fi
  rm -rf "$scratch"
}

show_report_in_finder() {
  /usr/bin/open -R "$final_zip" || true
}

open_report_email() {
  if ! /usr/bin/osascript "$kit/Support/Mail-Entwurf.applescript" "$final_zip" >/dev/null 2>&1; then
    show_report_in_finder
    dialog "Apple Mail konnte keinen Entwurf mit Anhang vorbereiten. Die Bericht-ZIP ist im Finder ausgewählt. Hänge sie in deinem E-Mail-Programm an eine Nachricht an kontakt@formnaro.de an." ok >/dev/null 2>&1 || true
  fi
}
interrupted() {
  if [ -n "$runner_pid" ]; then
    kill -TERM "$runner_pid" 2>/dev/null || true
    wait "$runner_pid" 2>/dev/null || true
  fi
  printf '%s\n' 'Durch den Benutzer abgebrochen.' >> "$report_dir/Startprotokoll.txt"
  if finish; then show_report_in_finder; fi
  exit 130
}
trap interrupted INT TERM HUP

fail() {
  printf '%s\n' "$1" | tee -a "$report_dir/Startprotokoll.txt"
  dialog "$1 Ein Bericht wird im Finder angezeigt." ok >/dev/null 2>&1 || true
  if finish; then show_report_in_finder; fi
  exit 1
}

[ "$(uname -s)" = Darwin ] || fail "Dieses Paket läuft auf macOS."
if [ "$(/usr/sbin/sysctl -n hw.optional.arm64 2>/dev/null)" != 1 ]; then
  fail "Dieses Paket braucht einen Mac mit Apple-Chip."
fi
choice="$(dialog "Dieser Test prüft Formnaro r3 mit einem separaten Testprofil. Deine Projekte werden dabei nicht verwendet. Bei «Komplett» folgen kurze Aufgaben zu den Funktionen, die nur du am Mac beurteilen kannst. Am Ende wird der Bericht als ZIP gespeichert. Dann wählst du, wie du ihn schicken möchtest." start)" || choice=Abbrechen
[ "$choice" != Abbrechen ] || fail "Test vor dem Start abgebrochen."
mode=auto
[ "$choice" != Komplett ] || mode=guided

zipfile=""
for possible in "$kit/$archive" "$kit/../$archive" "$HOME/Downloads/$archive"; do
  if [ -f "$possible" ]; then zipfile="$possible"; break; fi
done
if [ -z "$zipfile" ]; then
  choice="$(dialog "Formnaro r3 liegt noch nicht im Ordner Downloads. Soll der Test das Original-ZIP von GitHub laden? Es ist etwa 1,23 GB groß." download)" || choice=Abbrechen
  [ "$choice" = Herunterladen ] || fail "Download abgebrochen. Lege das Original-ZIP in Downloads und starte den Test erneut."
  zipfile="$scratch/$archive"
  echo "Formnaro wird heruntergeladen. Das kann einige Minuten dauern."
  /usr/bin/curl --proto '=https' --proto-redir '=https' --fail --location --retry 2 --connect-timeout 20 --max-time 1800 --progress-bar --output "$zipfile" "$url" ||
    fail "Der GitHub-Download ist fehlgeschlagen."
fi

echo "Prüfsumme wird kontrolliert und das Testpaket wird entpackt."
actual="$(/usr/bin/shasum -a 256 "$zipfile" | awk '{print $1}')"
printf 'Formnaro 0.157.1 r3\nArchive SHA-256: %s\n' "$actual" > "$report_dir/Startprotokoll.txt"
[ "$actual" = "$expected" ] || fail "Die Prüfsumme stimmt nicht mit Formnaro r3 überein. Bitte lade die ZIP-Datei erneut von der offiziellen Release-Seite."
/usr/bin/ditto -x -k "$zipfile" "$scratch/package" >> "$report_dir/Startprotokoll.txt" 2>&1 ||
  fail "Das ZIP ließ sich nicht entpacken. Bitte prüfe den freien Speicherplatz."
bundle="$scratch/package/${archive%.zip}"
app="$bundle/Formnaro.app"
bin="$app/Contents/MacOS/Formnaro"
[ -x "$bin" ] || fail "Formnaro.app ist im geprüften Paket nicht ausführbar."

echo "Die Funktionsprüfung startet. Das Testfenster öffnet und schließt sich mehrfach."
env ELECTRON_RUN_AS_NODE=1 ELECTRON_NO_ASAR=1 "$bin" "$kit/Support/test.mjs" "$bundle" "$report_dir" "$scratch" "$mode" > "$scratch/steuerung.log" 2>&1 &
runner_pid=$!
# Display progress while keeping the report ZIP free of raw machine logs.
tail -n +1 -F "$scratch/steuerung.log" 2>/dev/null &
tail_pid=$!
wait "$runner_pid"
rc=$?
runner_pid=""
kill "$tail_pid" 2>/dev/null || true
if [ "$rc" -ne 0 ] && [ ! -f "$report_dir/Bericht.html" ]; then
  fail "Der Testmotor konnte nicht starten. Öffne Formnaro r3 aus dem offiziellen ZIP einmal im Finder und versuche es erneut."
fi
if ! finish; then
  dialog "Die Bericht-ZIP konnte nicht erstellt werden. Der Ordner mit den Einzeldateien ist im Finder ausgewählt." ok >/dev/null 2>&1 || true
  exit 1
fi
if [ "$rc" -eq 0 ] && [ -f "$report_dir/Bericht.html" ] && [ -s "$final_zip" ]; then
  delivery="$(dialog "Die Bericht-ZIP ist fertig. Möchtest du sie per Mail an kontakt@formnaro.de schicken oder anders übermitteln?" delivery)" || delivery="Anders schicken"
  if [ "$delivery" = "Per Mail schicken" ]; then
    open_report_email
  else
    show_report_in_finder
  fi
else
  show_report_in_finder
fi
