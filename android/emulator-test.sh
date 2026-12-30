#!/usr/bin/env bash
# Exécuté par la CI, émulateur démarré : emulator-test.sh application|ar
set -u
adb shell settings put global hide_error_dialogs 1
adb install -r apk/debug/app-debug.apk
adb install -r apk/androidTest/debug/app-debug-androidTest.apk
adb logcat -G 16M; adb logcat -c
run() { timeout 400 adb shell am instrument -w -e class "fr.housemodeler.app.AppTest#$1" fr.housemodeler.app.test/androidx.test.runner.AndroidJUnitRunner | tee -a result.txt; }
if [ "$1" = ar ]; then
  adb install -r arcore.apk
  # Le visiteur virtuel se promène dans la scène filmée par la caméra de l'émulateur.
  ( sleep 10; adb emu automation play "$ANDROID_HOME/emulator/resources/macros/Walk_to_image_room" ) &
  run realiteAugmentee
else
  run stockageEtCapture
  run demoHorsLigne
fi
mkdir -p captures
adb pull /sdcard/Android/data/fr.housemodeler.app/files captures/ || true
adb logcat -d | grep -vE 'AppsFilter|WindowManager' | gzip > captures/logcat.txt.gz
cp result.txt captures/
grep -q 'OK (' result.txt && ! grep -qE 'FAILURES|INSTRUMENTATION_FAILED|Process crashed' result.txt
