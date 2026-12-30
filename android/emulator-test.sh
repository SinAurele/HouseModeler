#!/usr/bin/env bash
# Exécuté par la CI, émulateur démarré : emulator-test.sh application|ar
set -u
mkdir -p captures
adb shell settings put global hide_error_dialogs 1
adb install -r apk/debug/app-debug.apk
adb install -r apk/androidTest/debug/app-debug-androidTest.apk
adb logcat -G 16M; adb logcat -c
run() { timeout 420 adb shell am instrument -w -e class "fr.housemodeler.app.AppTest#$1" fr.housemodeler.app.test/androidx.test.runner.AndroidJUnitRunner | tee -a captures/result.txt; }
if [ "$1" = ar ]; then
  adb install -r arcore.apk
  # Sans carte graphique, un petit écran évite les trous d'images qui empêchent ARCore de démarrer.
  adb shell wm size 360x800; adb shell wm density 160; adb shell pm disable-user com.google.android.googlequicksearchbox; adb shell am kill-all; sleep 30
  python3 android/drive.py > captures/pilote.txt 2>&1 &
  sleep 4
  run realiteAugmentee
else
  run stockageEtCapture
  run demoHorsLigne
fi
adb pull /sdcard/Android/data/fr.housemodeler.app/files captures/ || true
adb logcat -d | grep -vE 'AppsFilter|WindowManager' | gzip > captures/logcat.txt.gz
kill %1 2>/dev/null
grep -q 'OK (' captures/result.txt && ! grep -qE 'FAILURES|INSTRUMENTATION_FAILED|Process crashed' captures/result.txt
