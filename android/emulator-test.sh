#!/usr/bin/env bash
# Exécuté par la CI, émulateur démarré.
set -u
adb install -r apk/debug/app-debug.apk
adb install -r apk/androidTest/debug/app-debug-androidTest.apk
[ -f arcore.apk ] && adb install -r arcore.apk
adb logcat -c
run() { adb shell am instrument -w -e class "fr.housemodeler.app.AppTest#$1" fr.housemodeler.app.test/androidx.test.runner.AndroidJUnitRunner | tee -a result.txt; }
run stockageEtCapture
run demoHorsLigne
# Le visiteur virtuel se promène dans la scène pendant le test de réalité augmentée.
( sleep 12; adb emu automation play "$ANDROID_HOME/emulator/resources/macros/Walk_to_image_room" ) &
run realiteAugmentee
mkdir -p captures
adb pull /sdcard/Android/data/fr.housemodeler.app/files captures/ || true
adb logcat -d | grep -E 'fr.housemodeler|ArCapture|AndroidRuntime|chromium|native_app|AR :' | tail -400 > captures/logcat.txt
cp result.txt captures/
! grep -qE 'FAILURES|INSTRUMENTATION_FAILED|Process crashed' result.txt
