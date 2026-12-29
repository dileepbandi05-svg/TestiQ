# Android testing

For Admin and Senior Testers. An Android test uses an app step by step, as a person would, and checks what is on the screen. Tests are written on the page **Android Testing**, without code.

## Start the device

The device runs on the computer that runs TEST IQ, not in a container.

1. Once: install Android Studio with its command-line tools, a Java JDK (17 or later) and Node.js 22. Then open a command window in the folder of TEST IQ and enter `start-android.cmd --install`. It downloads about 1.5 GB: the emulator, Android 15 and Appium. Google's licence terms apply.
2. Before testing: open `start-android.cmd` and wait until it says **Ready**. This takes about a minute. The page Android Testing then shows *Ready* as well.
3. Leave the window open while tests run. Closing the emulator, or Ctrl+C in the window, stops it.

The emulator needs about 3 GB of free memory. On macOS and Linux use `node scripts/android.mjs`.

**A real phone:** turn on USB debugging, connect the phone, and enter `start-android.cmd --phone`. Tests install apps on it, delete the data of the tested app, and take pictures of its screen, so use a phone kept for testing. Without `--phone` or `--wifi`, a connected phone is never used.

**A phone without a cable** (Android 11 or later, in the same Wi-Fi network as the computer):

1. On the phone, turn on *Developer options → Wireless debugging*.
2. Once for each phone: choose *Pair device with pairing code* there. Enter `start-android.cmd --pair <address>` with the address that this window of the phone shows, then the code.
3. Enter `start-android.cmd --wifi <address>` with the address on the page *Wireless debugging*. It is a different one, and it changes when wireless debugging is turned on again.

If the connection breaks, it is made again by itself, but a test that is running at that moment fails. Use wireless debugging only in a network you trust.

## Add the app

Under **Apps** choose **Upload APK** (at most 100 MB). For an app bundle (AAB), ask the developers for an APK. **New build** replaces the file; the tests then use the newest build, and the last five are kept. **Use an installed app** is for apps that are already on the device, by their package, for example `com.android.settings`.

An app for real phones only (ARM code without x86) may not run on the emulator.

## Write tests

**New collection** names the app. Each test in it has steps:

| Step | What it does |
| --- | --- |
| Tap, Hold, Type, Clear a field, Scroll to | Uses an element. Hold presses for one second |
| Swipe | Up, down, left or right, as the finger moves: over an element, for example a card, or over the middle of the screen |
| Go back, Close and open the app | |
| Should see, Should not see, Text should be, Text should contain | Checks. A test needs at least one |
| Take a picture | Keeps the screen as evidence |

**Finding an element:** by its text, a part of its text, its id (ask the developers, for example `login_button`), its description for screen readers, or XPath. If a test fails, its evidence contains a list of all elements that were on the screen, with their texts and ids.

Each step waits for its element, 15 seconds unless you change it. `{{username}}` and `{{password}}` stand for the test account of the environment, and secrets can be used by name.

Normally a test starts with an empty app, as after installing. Choose *What earlier tests left* to continue where the test before stopped.

An app contains the address of its server itself. The address of the environment is not passed to it, so choose the environment that fits the build.

## Results

Runs work like all others: every test has its steps, a picture of the last screen and, if it failed, the elements on it. A failed test also has a video and the log that the app wrote.

**Crashes:** a test fails when the app crashes or hangs (Android calls this ANR), also when all its steps had passed. The result names the fault, and the file `crash.txt` shows where in the code it happened.

**Video:** kept if the test fails, always or never, as you choose in the test. It shows everything on the screen, so do not show real personal data in tests. Android films in parts of three minutes. Of a longer test you get only the last part, unless the program ffmpeg is installed on the computer.

**Log:** only the lines of the tested app, at most the last 3,000. Passwords and secrets that TEST IQ knows are hidden in it. In the video they are not.

 Failed tests can be repeated and reported as defects, and collections can be part of a pipeline or schedule. The device must be started at that time.
