import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  patchTauriAndroidProject,
  previousSafeAreaMainActivityForTest,
  previousGestureMainActivityForTest,
  previousSystemBarsMainActivityForTest,
} from "./patch_tauri_android.mjs";

const androidRoot = "web/src-tauri/gen/android/app";
const packageName = "com.tgk30.debridstreamer";
const legacyCookieActivity = `package ${packageName}

import android.os.Bundle
import android.webkit.CookieManager
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }

  override fun onWebViewCreate(webView: WebView) {
    CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)
    super.onWebViewCreate(webView)
  }
}
`;
const darkSystemBarCookieActivity = `package ${packageName}

import android.graphics.Color
import android.os.Bundle
import android.webkit.CookieManager
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)
  }

  override fun onWebViewCreate(webView: WebView) {
    CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)
    super.onWebViewCreate(webView)
  }
}
`;

const generatedTheme = `<resources xmlns:tools="http://schemas.android.com/tools">
    <!-- Base application theme. -->
    <style name="Theme.debridstreamer" parent="Theme.Material3.DayNight.NoActionBar">
        <!-- Customize your theme here. -->
    </style>
</resources>
`;

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), "yawf-tauri-android-"));
  const app = join(root, androidRoot);
  const java = join(app, "src/main/java", ...packageName.split("."));
  mkdirSync(java, { recursive: true });
  writeFileSync(
    join(app, "build.gradle.kts"),
    `android {
    compileSdk = 37
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "${packageName}"
        targetSdk = 37
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
        }
        getByName("release") {
            isMinifyEnabled = true
        }
    }
}

dependencies {
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
}
`,
  );
  writeFileSync(
    join(app, "src/main/AndroidManifest.xml"),
    `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.INTERNET" />

    <!-- AndroidTV support -->
    <uses-feature android:name="android.software.leanback" android:required="false" />

    <application
        android:icon="@mipmap/ic_launcher"
        android:label="@string/app_name"
        android:theme="@style/Theme.debridstreamer"
        android:usesCleartextTraffic="\${usesCleartextTraffic}">
        <activity
            android:configChanges="orientation|keyboardHidden|keyboard|screenSize|locale|smallestScreenSize|screenLayout|uiMode"
            android:launchMode="singleTask"
            android:label="@string/main_activity_title"
            android:name=".MainActivity"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
                <!-- AndroidTV support -->
                <category android:name="android.intent.category.LEANBACK_LAUNCHER" />
            </intent-filter>
        </activity>

        <provider
          android:name="androidx.core.content.FileProvider"
          android:authorities="\${applicationId}.fileprovider"
          android:exported="false"
          android:grantUriPermissions="true">
          <meta-data
            android:name="android.support.FILE_PROVIDER_PATHS"
            android:resource="@xml/file_paths" />
        </provider>
    </application>
</manifest>
`,
  );
  for (const directory of ["values", "values-night"]) {
    mkdirSync(join(app, "src/main/res", directory), { recursive: true });
    writeFileSync(join(app, "src/main/res", directory, "themes.xml"), generatedTheme);
  }
  writeFileSync(
    join(java, "MainActivity.kt"),
    `package ${packageName}

import android.os.Bundle
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }
}
`,
  );
  return { root, app, mainActivity: join(java, "MainActivity.kt") };
}

function withFixture(run) {
  const fixture = createFixture();
  try {
    run(fixture);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

function assertSafeAreaWebViewCreateContract(activity) {
  const createStart = activity.indexOf("  override fun onWebViewCreate");
  const createEnd = activity.indexOf("  override fun onResume");
  assert.ok(createStart >= 0, "onWebViewCreate must exist");
  assert.ok(createEnd > createStart, "onWebViewCreate must end before resume handling");
  const createBody = activity.slice(createStart, createEnd);
  const unsupportedGuardIndex = createBody.indexOf("if (!webViewCompatibility.supported)");
  const firstSuperIndex = createBody.indexOf("super.onWebViewCreate(webView)");
  const unsupportedReturnIndex = createBody.indexOf("      return", firstSuperIndex);
  const detachPreviousIndex = createBody.indexOf("detachSafeAreaBridge()");
  const attachNewIndex = createBody.indexOf("safeAreaWebView = webView");
  const attachBridgeIndex = createBody.indexOf(
    "webView.addJavascriptInterface(safeAreaBridge, SAFE_AREA_BRIDGE_NAME)",
  );
  const supportedSuperIndex = createBody.lastIndexOf("super.onWebViewCreate(webView)");

  assert.ok(unsupportedGuardIndex >= 0, "unsupported WebView guard must exist");
  assert.ok(firstSuperIndex > unsupportedGuardIndex, "unsupported path must invoke the base hook");
  assert.ok(
    unsupportedReturnIndex > firstSuperIndex && unsupportedReturnIndex < detachPreviousIndex,
    "unsupported path must return before any safe-area attachment",
  );
  assert.ok(detachPreviousIndex >= 0, "replacement must detach the prior bridge");
  assert.ok(attachNewIndex >= 0, "replacement must retain the new WebView identity");
  assert.ok(attachBridgeIndex > attachNewIndex, "supported path must attach the safe-area bridge");
  assert.ok(
    supportedSuperIndex > attachBridgeIndex && supportedSuperIndex !== firstSuperIndex,
    "supported path must attach the safe-area bridge before its base hook",
  );
}

test("patches the origin-attested Server Mode player bridge idempotently", () => {
  withFixture(({ root, app, mainActivity }) => {
    const initial = patchTauriAndroidProject({ root });
    assert.equal(initial.changed, true);
    assert.equal(initial.gradleChanged, true);
    assert.equal(initial.activityChanged, true);
    assert.equal(initial.manifestChanged, true);
    const updater = readFileSync(join(dirname(mainActivity), "YawfAndroidUpdater.kt"), "utf8");
    assert.match(updater, /class YawfAndroidUpdater/);
    assert.doesNotMatch(updater, /@JavascriptInterface/);
    const updatePaths = readFileSync(join(app, "src/main/res/xml/yawf_update_paths.xml"), "utf8");
    assert.match(updatePaths, /<files-path name="updates" path="updates\/" \/>/);
    assert.doesNotMatch(updatePaths, /root-path|cache-path|external-path|external-files-path/);


    const gradle = readFileSync(join(app, "build.gradle.kts"), "utf8");
    const activity = readFileSync(mainActivity, "utf8");
    const manifest = readFileSync(join(app, "src/main/AndroidManifest.xml"), "utf8");
    assert.match(
      gradle,
      /defaultConfig \{\n        manifestPlaceholders\["usesCleartextTraffic"\] = "true"/,
    );
    assert.doesNotMatch(gradle, /usesCleartextTraffic"\] = "false"/);
    assert.equal(
      gradle.match(/implementation\("androidx\.webkit:webkit:1\.14\.0"\)/g)?.length,
      1,
    );
    assert.match(manifest, /android.permission.REQUEST_INSTALL_PACKAGES/);
    assert.match(manifest, /android:name=".YawfUpdateFileProvider"/);
    assert.match(manifest, /android:authorities="\$\{applicationId\}.updates"/);
    assert.match(activity, /androidUpdater = YawfAndroidUpdater.attach\(this\)/);
    assert.match(activity, /override fun onResume\(\)/);
    assert.match(activity, /override fun onPause\(\)/);
    assert.match(activity, /@Keep\n  fun checkAndroidUpdates\(\)/);
    assert.match(activity, /override fun onWebViewCreate\(webView: WebView\)/);
    assert.match(activity, /setAcceptThirdPartyCookies\(webView, true\)/);
    assert.match(activity, /statusBarStyle = SystemBarStyle\.dark\(Color\.TRANSPARENT\)/);
    assert.match(activity, /navigationBarStyle = SystemBarStyle\.dark\(Color\.TRANSPARENT\)/);
    assert.equal(activity.match(/@JavascriptInterface/g)?.length, 2);
    assert.equal(activity.match(/addJavascriptInterface/g)?.length, 1);
    assert.match(activity, /private const val SERVER_PLAYER_BRIDGE_NAME = "__YAWF_SERVER_PLAYER__"/);
    assert.match(activity, /WebViewFeature\.WEB_MESSAGE_LISTENER/);
    assert.match(activity, /WebViewCompat\.addWebMessageListener\(/);
    assert.match(activity, /setOf\("\*"\)/);
    assert.match(activity, /message\.type == WebMessageCompat\.TYPE_STRING/);
    const messageListener = activity.slice(
      activity.indexOf("WebViewCompat.addWebMessageListener"),
      activity.indexOf("private fun handleServerPlayerMessage"),
    );
    assert.ok(messageListener.indexOf("isMainFrame &&") < messageListener.indexOf("message.data"));
    assert.ok(
      messageListener.indexOf("safeAreaWebView === view") < messageListener.indexOf("message.data"),
    );
    assert.ok(
      messageListener.indexOf("message.type == WebMessageCompat.TYPE_STRING") <
        messageListener.indexOf("message.data"),
    );
    assert.match(activity, /!isMainFrame/);
    assert.match(activity, /currentTopOrigin\(webView\) != sourceOrigin/);
    assert.match(activity, /sourceOriginUri: Uri/);
    assert.match(activity, /pending\.replyProxy !== replyProxy/);
    assert.match(activity, /pending\.challenge != challenge/);
    assert.match(activity, /SERVER_PLAYER_TIMEOUT_MS = 30_000L/);
    assert.match(activity, /SERVER_PLAYER_RATE_LIMIT = 4/);
    assert.match(activity, /serverPlayerPending != null/);
    assert.match(activity, /keys == setOf\("action", "requestId"\)/);
    assert.match(activity, /keys == setOf\("action", "requestId", "challenge"\)/);
    assert.match(
      activity,
      /keys == setOf\("action", "requestId", "challenge", "positionMs"\)\) \{\n      val positionMs = message\.opt\("positionMs"\) as\? Int \?: return\n      if \(positionMs <= 0\) return\n/,
    );
    assert.match(
      activity,
      /if \(challenge != null\) reply\.put\("challenge", challenge\)\.put\("acceptsPositionMs", true\)/,
    );
    assert.match(activity, /keys != setOf\("action", "requestId", "url"\)/);
    assert.match(activity, /segments\[routeIndex\] != "api"/);
    assert.match(activity, /segments\[routeIndex \+ 1\] != "external-stream"/);
    assert.match(activity, /path\.contains\('%'\)/);
    assert.match(activity, /targetOrigin != sourceOrigin/);
    assert.match(activity, /uri\.encodedQuery != null/);
    assert.match(activity, /uri\.encodedFragment != null/);
    assert.match(activity, /parsedHost\.removePrefix\("\["\)\.removeSuffix\("\]"\)/);
    assert.match(activity, /if \(host\.isEmpty\(\) \|\| host\.contains\('\['\) \|\| host\.contains\('\]'\)\) return null/);
    assert.match(activity, /setTitle\("Open external player\?"\)/);
    assert.match(activity, /setPositiveButton\("Open player"\)/);
    assert.match(activity, /setNegativeButton\("Cancel"\)/);
    assert.match(activity, /pending\.origin\.display\(\)/);
    assert.doesNotMatch(activity, /setMessage\([^)]*pending\.url/s);
    assert.match(activity, /Intent\(Intent\.ACTION_VIEW\)/);
    assert.match(activity, /setDataAndType\(Uri\.parse\(pending\.url\), "video\/\*"\)/);
    const externalVideoIntent = activity.slice(
      activity.indexOf("val viewIntent = Intent(Intent.ACTION_VIEW)"),
      activity.indexOf('startActivity(Intent.createChooser(viewIntent, "Open external player"))'),
    );
    // Just Player uses these documented extras for the display title, to begin
    // a warm handoff, and to start where the person was. Nothing else about the
    // stream or profile leaves the app.
    assert.deepEqual(
      [...externalVideoIntent.matchAll(/putExtra\(([^)]+)\)/g)].map((extra) => extra[1]),
      ['"title", "YAWF Stream"', '"position", positionMs'],
    );
    assert.match(externalVideoIntent, /if \(positionMs != null\) putExtra\("position", positionMs\)/);

    assert.match(
      activity,
      /override fun onPause\(\) \{\n[^}]*super\.onPause\(\)\n[^}]*if \(safeAreaWebView != null\) CookieManager\.getInstance\(\)\.flush\(\)\n  \}/,
      "leaving the app keeps the sign-in; Android alone writes it up to 30 s late",
    );

    const systemBars = activity.slice(
      activity.indexOf("private fun attachSystemBarsBridge"),
      activity.indexOf("private fun handleServerPlayerMessage"),
    );
    assert.match(activity, /private const val SYSTEM_BARS_BRIDGE_NAME = "__YAWF_SYSTEM_BARS__"/);
    assert.ok(systemBars.indexOf("isMainFrame &&") < systemBars.indexOf("message.data"));
    assert.ok(systemBars.indexOf("safeAreaWebView === view") < systemBars.indexOf("message.data"));
    assert.ok(
      systemBars.indexOf("message.type == WebMessageCompat.TYPE_STRING") <
        systemBars.indexOf("message.data"),
    );
    assert.equal(systemBars.match(/message\.data/g)?.length, 1);
    assert.deepEqual(
      [...systemBars.matchAll(/^\s+(".*?") -> (.*)$/gm)].map((branch) => branch.slice(1)),
      [
        ['"light"', "applySystemBarContrast(view, lightPage = true)"],
        ['"dark"', "applySystemBarContrast(view, lightPage = false)"],
      ],
      "the page may only choose between two fixed icon colors",
    );
    assert.match(systemBars, /\) \{ view, message, _, isMainFrame, _ ->/);
    assert.doesNotMatch(systemBars, /replyProxy|postMessage|evaluateJavascript|Intent|JSONObject|hide\(|show\(/);
    assert.match(activity, /WebViewCompat\.removeWebMessageListener/);
    assert.doesNotMatch(activity, /mobile_open_external_player/);
    assert.match(
      activity,
      /private const val SAFE_AREA_BRIDGE_NAME = "__YAWF_NATIVE_SAFE_AREA__"/,
    );
    assert.match(activity, /@Keep\nclass YawfSafeAreaBridge\(/);
    assert.match(activity, /fun getInsets\(\): String = snapshot\.get\(\)\.safeArea/);
    assert.match(activity, /fun getSystemGestureInsets\(\): String = snapshot\.get\(\)\.systemGestures/);
    const bridgeClass = activity.slice(
      activity.indexOf("@Keep\nclass YawfSafeAreaBridge"),
      activity.indexOf("\n\nclass MainActivity"),
    );
    assert.doesNotMatch(bridgeClass, /WebView|Activity|Context|Intent/);
    assert.deepEqual(
      [...bridgeClass.matchAll(/@JavascriptInterface\s+fun (\w+)/g)].map((match) => match[1]),
      ["getInsets", "getSystemGestureInsets"],
      "the existing read-only bridge must expose only the two numeric snapshots",
    );
    assert.match(activity, /private val safeAreaSnapshot = AtomicReference\(YawfInsetSnapshot\(EMPTY_SAFE_AREA, EMPTY_SAFE_AREA\)\)/);
    assert.match(activity, /webView\.addJavascriptInterface\(safeAreaBridge, SAFE_AREA_BRIDGE_NAME\)/);
    assertSafeAreaWebViewCreateContract(activity);
    const reorderedSupportedSuper = activity
      .replace(
        "    safeAreaWebView = webView\n    webView.addJavascriptInterface(safeAreaBridge, SAFE_AREA_BRIDGE_NAME)",
        "    safeAreaWebView = webView\n    super.onWebViewCreate(webView)\n    webView.addJavascriptInterface(safeAreaBridge, SAFE_AREA_BRIDGE_NAME)",
      )
      .replace(
        "    CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)\n    super.onWebViewCreate(webView)",
        "    CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)",
      );
    assert.notEqual(reorderedSupportedSuper, activity);
    assert.throws(
      () => assertSafeAreaWebViewCreateContract(reorderedSupportedSuper),
      /supported path must attach the safe-area bridge before its base hook/,
    );
    const missingUnsupportedReturn = activity.replace(
      "      super.onWebViewCreate(webView)\n      return\n    }\n    detachSafeAreaBridge()",
      "      super.onWebViewCreate(webView)\n    }\n    detachSafeAreaBridge()",
    );
    assert.notEqual(missingUnsupportedReturn, activity);
    assert.throws(
      () => assertSafeAreaWebViewCreateContract(missingUnsupportedReturn),
      /unsupported path must return before any safe-area attachment/,
    );
    assert.match(activity, /val windowInsets = ViewCompat\.getRootWindowInsets\(webView\) \?: return/);
    assert.match(activity, /WindowInsetsCompat\.Type\.systemBars\(\) or WindowInsetsCompat\.Type\.displayCutout\(\)/);
    for (const side of ["top", "right", "bottom", "left"]) {
      assert.match(activity, new RegExp(`persistent\\.${side}\\.coerceAtLeast\\(0\\)`));
    }
    const refreshInsets = activity.slice(activity.indexOf("  private fun refreshSafeAreaInsets"), activity.indexOf("  private fun detachSafeAreaBridge"));
    assert.doesNotMatch(refreshInsets, /systemWindowInset|Type\.ime\(\)/);
    assert.match(activity, /YawfImeController\(webView\)\.also \{ it\.attach\(exclusiveWebViewListener = true\) \}/);
    assert.equal(activity.match(/imeController\?\.destroy\(\)/g)?.length, 2);
    assert.match(activity, /imeController\?\.onConfigurationChanged\(\)/);
    assert.match(manifest, /android:windowSoftInputMode="adjustResize"/);
    assert.equal(readFileSync(join(dirname(mainActivity), "YawfImeController.kt"), "utf8"), readFileSync(new URL("./android/YawfImeController.kt", import.meta.url), "utf8"));
    assert.match(activity, /    YawfFileSaver\.attach\(this, webView\) \{ view -> safeAreaWebView === view \}\n/);
    assert.equal(readFileSync(join(dirname(mainActivity), "YawfFileSaver.kt"), "utf8"), readFileSync(new URL("./android/YawfFileSaver.kt", import.meta.url), "utf8"));
    assert.match(activity, /addOnLayoutChangeListener\(layoutListener\)/);
    assert.match(activity, /addOnGlobalLayoutListener\(globalLayoutListener\)/);
    assert.match(activity, /override fun onConfigurationChanged\(newConfig: Configuration\)/);
    assert.match(activity, /removeOnLayoutChangeListener/);
    assert.match(activity, /removeOnGlobalLayoutListener/);
    assert.match(activity, /removeJavascriptInterface\(SAFE_AREA_BRIDGE_NAME\)/);
    assert.match(
      activity,
      /private const val SAFE_AREA_CHANGE_SCRIPT = "window\.dispatchEvent\(new Event\('yawf-native-safe-area-change'\)\)"/,
    );
    assert.match(activity, /safeAreaSnapshot\.getAndSet\(nextSnapshot\) != nextSnapshot/);
    assert.match(activity, /webView\.evaluateJavascript\(SAFE_AREA_CHANGE_SCRIPT, null\)/);
    assert.match(activity, /if \(safeAreaWebView !== webView\) return/);
    const detachStart = activity.indexOf("  private fun detachSafeAreaBridge()");
    assert.ok(detachStart >= 0, "detachSafeAreaBridge must exist");
    const detachBody = activity.slice(detachStart);
    const resetSnapshotIndex = detachBody.indexOf("safeAreaSnapshot.set(YawfInsetSnapshot(EMPTY_SAFE_AREA, EMPTY_SAFE_AREA))");
    const nullableWebViewIndex = detachBody.indexOf("val webView = safeAreaWebView ?: return");
    assert.ok(resetSnapshotIndex >= 0, "detach must reset the cached snapshot");
    assert.ok(nullableWebViewIndex >= 0, "detach must retain its nullable WebView guard");
    assert.ok(
      resetSnapshotIndex < nullableWebViewIndex,
      "detach must reset the cached snapshot before its nullable WebView guard",
    );
    const createStart = activity.indexOf("  override fun onWebViewCreate");
    const createEnd = activity.indexOf("  override fun onResume");
    const createBody = activity.slice(createStart, createEnd);
    const detachPreviousIndex = createBody.indexOf("detachSafeAreaBridge()");
    const attachNewIndex = createBody.indexOf("safeAreaWebView = webView");
    assert.ok(detachPreviousIndex >= 0, "replacement must detach the prior bridge");
    assert.ok(attachNewIndex >= 0, "replacement must retain the new WebView identity");
    assert.ok(
      detachPreviousIndex < attachNewIndex,
      "replacement must detach the prior bridge before retaining the new WebView",
    );
    assert.doesNotMatch(activity, /setWebViewClient|setOnApplyWindowInsetsListener/);
    assert.doesNotMatch(manifest, /android\.software\.leanback/);
    assert.doesNotMatch(manifest, /LEANBACK_LAUNCHER/);
    assert.match(manifest, /android\.intent\.category\.LAUNCHER/);
    assert.match(manifest, /android\.permission\.INTERNET/);
    assert.match(manifest, /androidx\.core\.content\.FileProvider/);

    const repeat = patchTauriAndroidProject({ root });
    assert.deepEqual(repeat, {
      androidRoot: join(root, "web/src-tauri/gen/android"),
      changed: false,
      gradleChanged: false,
      activityChanged: false,
      manifestChanged: false,
    });
  });
});

test("migrates every exact earlier activity including the safe-area template", () => {
  // Installed builds were generated from this exact revision. Editing it would
  // leave them unrecognized instead of migrated.
  assert.equal(
    createHash("sha256").update(previousSystemBarsMainActivityForTest(packageName)).digest("hex"),
    "cff6537ff33b002267e0f1e2c053268ac14c470d3c0383b7ea2af254ca8b6aed",
  );
  for (const previousActivity of [
    legacyCookieActivity,
    darkSystemBarCookieActivity,
    previousSafeAreaMainActivityForTest(packageName),
    previousGestureMainActivityForTest(packageName),
    previousSystemBarsMainActivityForTest(packageName),
  ]) {
    withFixture(({ root, mainActivity }) => {
      patchTauriAndroidProject({ root });
      writeFileSync(mainActivity, previousActivity);

      const migrated = patchTauriAndroidProject({ root });
      assert.equal(migrated.activityChanged, true);
      assert.equal(migrated.gradleChanged, false);
      assert.equal(migrated.manifestChanged, false);
      const migratedActivity = readFileSync(mainActivity, "utf8");
      assert.notEqual(migratedActivity, previousActivity);
      assert.match(
        migratedActivity,
        /statusBarStyle = SystemBarStyle\.dark\(Color\.TRANSPARENT\)/,
      );
      assert.match(
        migratedActivity,
        /navigationBarStyle = SystemBarStyle\.dark\(Color\.TRANSPARENT\)/,
      );
      assert.match(migratedActivity, /@Keep\nclass YawfSafeAreaBridge/);
      assert.match(migratedActivity, /AtomicReference\(YawfInsetSnapshot\(EMPTY_SAFE_AREA, EMPTY_SAFE_AREA\)\)/);
      assert.match(migratedActivity, /WebViewCompat\.addWebMessageListener/);
      assert.match(migratedActivity, /pending\.replyProxy !== replyProxy/);
      assert.equal(migratedActivity.match(/@JavascriptInterface/g)?.length, 2);

      const repeat = patchTauriAndroidProject({ root });
      assert.equal(repeat.changed, false);
      assert.equal(readFileSync(mainActivity, "utf8"), migratedActivity);
    });
  }
});

test("fails closed when the generated Tauri template drifts", () => {
  withFixture(({ root, app }) => {
    const gradlePath = join(app, "build.gradle.kts");
    writeFileSync(
      gradlePath,
      readFileSync(gradlePath, "utf8").replace(
        'manifestPlaceholders["usesCleartextTraffic"] = "false"',
        'manifestPlaceholders["usesCleartextTraffic"] = false',
      ),
    );
    assert.throws(
      () => patchTauriAndroidProject({ root }),
      /does not match the supported Tauri Android template/,
    );
  });

  withFixture(({ root, mainActivity }) => {
    writeFileSync(
      mainActivity,
      readFileSync(mainActivity, "utf8").replace(
        "import androidx.activity.enableEdgeToEdge",
        "import androidx.activity.EdgeToEdge",
      ),
    );
    assert.throws(
      () => patchTauriAndroidProject({ root }),
      /does not match the supported Tauri Android template/,
    );
  });

  withFixture(({ root, app, mainActivity }) => {
    patchTauriAndroidProject({ root });
    const gradlePath = join(app, "build.gradle.kts");
    const initialGradle = readFileSync(gradlePath, "utf8");
    writeFileSync(
      mainActivity,
      readFileSync(mainActivity, "utf8").replace(
        "  fun getInsets(): String = snapshot.get()",
        "  fun getInsets(): String = snapshot.get()\n\n  @JavascriptInterface\n  fun extra(): String = snapshot.get()",
      ),
    );
    assert.throws(
      () => patchTauriAndroidProject({ root }),
      /does not match the supported Tauri Android template/,
    );
    assert.equal(readFileSync(gradlePath, "utf8"), initialGradle);
  });

  withFixture(({ root, app, mainActivity }) => {
    patchTauriAndroidProject({ root });
    const gradlePath = join(app, "build.gradle.kts");
    const initialGradle = readFileSync(gradlePath, "utf8");
    writeFileSync(
      mainActivity,
      readFileSync(mainActivity, "utf8").replace(
        "private const val SERVER_PLAYER_TIMEOUT_MS = 30_000L",
        "private const val SERVER_PLAYER_TIMEOUT_MS = 60_000L",
      ),
    );
    assert.throws(
      () => patchTauriAndroidProject({ root }),
      /does not match the supported Tauri Android template/,
    );
    assert.equal(readFileSync(gradlePath, "utf8"), initialGradle);
  });

  withFixture(({ root, app }) => {
    const gradlePath = join(app, "build.gradle.kts");
    const initialGradle = readFileSync(gradlePath, "utf8");
    const manifestPath = join(app, "src/main/AndroidManifest.xml");
    writeFileSync(
      manifestPath,
      readFileSync(manifestPath, "utf8").replace(
        'android:name="android.software.leanback" android:required="false"',
        'android:name="android.software.leanback" android:required="true"',
      ),
    );
    assert.throws(
      () => patchTauriAndroidProject({ root }),
      /does not match the supported Tauri Android phone template/,
    );
    assert.equal(readFileSync(gradlePath, "utf8"), initialGradle);
  });
});

test("pins the audited SDK level and rejects unreviewed template targets before writing", () => {
  for (const sdk of [36, 37, 38]) {
    withFixture(({ root, app }) => {
      const path = join(app, "build.gradle.kts");
      const original = readFileSync(path, "utf8").replaceAll("Sdk = 37", `Sdk = ${sdk}`);
      writeFileSync(path, original);
      if (sdk === 38) {
        assert.throws(() => patchTauriAndroidProject({ root }), /Unsupported generated Android/);
        assert.equal(readFileSync(path, "utf8"), original);
      } else {
        patchTauriAndroidProject({ root });
        const patched = readFileSync(path, "utf8");
        assert.match(patched, /compileSdk = 36/);
        assert.match(patched, /targetSdk = 36/);
        assert.doesNotMatch(patched, /Sdk = 37/);
        assert.equal(patchTauriAndroidProject({ root }).changed, false);
      }
    });
  }
});


const originalConfigChanges = "orientation|keyboardHidden|keyboard|screenSize|locale|smallestScreenSize|screenLayout|uiMode";
const retainedConfigChanges = `${originalConfigChanges}|assetsPaths`;

function assertManifestRejectedWithoutWrites(edit, expected = /Unsupported Android MainActivity configuration template/) {
  withFixture(({ root, app, mainActivity }) => {
    const manifestPath = join(app, "src/main/AndroidManifest.xml");
    const manifest = readFileSync(manifestPath, "utf8");
    const edited = edit(manifest);
    assert.notEqual(edited, manifest, "the invalid-template fixture must change actual input");
    writeFileSync(manifestPath, edited);
    const paths = [manifestPath, mainActivity, join(app, "build.gradle.kts")];
    const before = paths.map((path) => readFileSync(path, "utf8"));
    assert.throws(() => patchTauriAndroidProject({ root }), expected);
    assert.deepEqual(paths.map((path) => readFileSync(path, "utf8")), before);
    for (const name of ["YawfAndroidUpdater.kt", "YawfFullscreenController.kt", "YawfImeController.kt", "YawfFileSaver.kt"]) {
      assert.equal(existsSync(join(dirname(mainActivity), name)), false);
    }
  });
}

test("retains the live MainActivity for assets-path overlays without broadening other configuration handling", () => {
  withFixture(({ root, app, mainActivity }) => {
    const manifestPath = join(app, "src/main/AndroidManifest.xml");
    patchTauriAndroidProject({ root });
    const manifest = readFileSync(manifestPath, "utf8");
    assert.equal(manifest.match(/android:configChanges="([^"]*)"/)[1], retainedConfigChanges);
    assert.doesNotMatch(manifest, /allKnown|resourcesUnused/);
    const activity = readFileSync(mainActivity, "utf8");
    const body = /override fun onConfigurationChanged\(newConfig: Configuration\) \{([^}]+)\}/.exec(activity)?.[1];
    assert.ok(body, "the retained Activity must forward resource/inset updates");
    assert.ok(body.indexOf("super.onConfigurationChanged(newConfig)") >= 0);
    assert.match(body, /fullscreenController\?\.onConfigurationChanged\(\)/);
    assert.match(body, /imeController\?\.onConfigurationChanged\(\)/);
    assert.match(body, /safeAreaWebView\?\.post/);
    assert.doesNotMatch(body, /loadUrl|reload|setWebView|onCreate|onDestroy/);
    assert.equal(patchTauriAndroidProject({ root }).changed, false);
    assert.equal(readFileSync(manifestPath, "utf8"), manifest);
  });
});

test("changes only MainActivity configuration and preserves other activities and permissions", () => {
  withFixture(({ root, app }) => {
    const manifestPath = join(app, "src/main/AndroidManifest.xml");
    const otherActivity = `        <activity android:name=".OtherActivity" android:configChanges="${originalConfigChanges}" android:exported="false" />`;
    const permission = '    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />';
    writeFileSync(manifestPath, readFileSync(manifestPath, "utf8")
      .replace("    <application", `${permission}\n    <application`)
      .replace("    </application>", `${otherActivity}\n    </application>`));
    patchTauriAndroidProject({ root });
    const manifest = readFileSync(manifestPath, "utf8");
    assert.ok(manifest.includes(otherActivity), "unrelated activities must remain byte-identical");
    assert.ok(manifest.includes(permission), "existing permissions must remain byte-identical");
    assert.equal(manifest.match(/\|assetsPaths/g)?.length, 1);
    assert.ok(manifest.includes(`android:configChanges="${retainedConfigChanges}"`));
  });
});

test("rejects unknown MainActivity configuration flags before any generated writes", () => {
  for (const flag of ["unknownConfiguration", "allKnown", "resourcesUnused"]) {
    assertManifestRejectedWithoutWrites((manifest) => manifest.replace(originalConfigChanges, `${originalConfigChanges}|${flag}`));
  }
});

test("rejects malformed MainActivity configuration attributes before any generated writes", () => {
  for (const invalid of [
    `android:configChanges='${originalConfigChanges}'`,
    `android:configChanges="${originalConfigChanges}|"`,
    `android:configChanges="orientation|orientation"`,
  ]) {
    assertManifestRejectedWithoutWrites((manifest) => manifest.replace(`android:configChanges="${originalConfigChanges}"`, invalid));
  }
});

test("rejects duplicate MainActivity configuration attributes before any generated writes", () => {
  assertManifestRejectedWithoutWrites((manifest) => manifest.replace(
    `android:configChanges="${originalConfigChanges}"`,
    `android:configChanges="${originalConfigChanges}" android:configChanges="${originalConfigChanges}"`,
  ));
});

test("rejects missing MainActivity configuration attributes before any generated writes", () => {
  assertManifestRejectedWithoutWrites((manifest) => manifest.replace(`android:configChanges="${originalConfigChanges}"`, ""));
});

test("rejects missing or duplicate MainActivity declarations before any generated writes", () => {
  const expected = /Unsupported Android MainActivity configuration template|Android keyboard activity anchor missing or duplicated/;
  assertManifestRejectedWithoutWrites((manifest) => manifest.replace('android:name=".MainActivity"', 'android:name=".RenamedActivity"'), expected);
  assertManifestRejectedWithoutWrites((manifest) => manifest.replace("    </application>",
    `        <activity android:name=".MainActivity" android:configChanges="${originalConfigChanges}" />\n    </application>`), expected);
});

test("rejects duplicate MainActivity name attributes before any generated writes", () => {
  assertManifestRejectedWithoutWrites((manifest) => manifest.replace('android:name=".MainActivity"', 'android:name=".MainActivity" android:name=".OtherActivity"'));
});

test("opens on the app's dark background instead of the Material white and purple", () => {
  withFixture(({ root, app }) => {
    const paths = ["values", "values-night"].map((name) => join(app, "src/main/res", name, "themes.xml"));
    patchTauriAndroidProject({ root });
    for (const path of paths) {
      const theme = readFileSync(path, "utf8");
      for (const item of ["windowBackground", "statusBarColor", "navigationBarColor"]) {
        assert.ok(theme.includes(`<item name="android:${item}">#06070A</item>`), item);
      }
      assert.match(theme, /<item name="android:windowLightStatusBar">false<\/item>/);
      assert.match(theme, /<style name="Theme\.debridstreamer" parent="Theme\.Material3\.DayNight\.NoActionBar">/);
    }
    assert.equal(patchTauriAndroidProject({ root }).changed, false);
  });
});

test("replaces the template's launcher icon with the YAWF Stream icon in every size", () => {
  withFixture(({ root, app }) => {
    const res = join(app, "src/main/res");
    mkdirSync(join(res, "mipmap-hdpi"), { recursive: true });
    writeFileSync(join(res, "mipmap-hdpi/ic_launcher.png"), "template icon");
    patchTauriAndroidProject({ root });
    for (const [density, launcher, layer] of [["mdpi", 48, 108], ["hdpi", 72, 162], ["xhdpi", 96, 216], ["xxhdpi", 144, 324], ["xxxhdpi", 192, 432]]) {
      for (const [name, size] of [["", launcher], ["_round", launcher], ["_foreground", layer], ["_background", layer]]) {
        const png = readFileSync(join(res, `mipmap-${density}/ic_launcher${name}.png`));
        assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [size, size], `${density}${name}`);
      }
    }
    const adaptive = readFileSync(join(res, "mipmap-anydpi-v26/ic_launcher.xml"), "utf8");
    assert.match(adaptive, /@mipmap\/ic_launcher_background[\s\S]*@mipmap\/ic_launcher_foreground/);
    assert.equal(patchTauriAndroidProject({ root }).changed, false);
  });
});

test("refuses an unknown generated theme before writing anything", () => {
  withFixture(({ root, app, mainActivity }) => {
    const night = join(app, "src/main/res/values-night/themes.xml");
    writeFileSync(night, generatedTheme.replace("Material3", "MaterialComponents"));
    const watched = [night, join(app, "src/main/res/values/themes.xml"), mainActivity, join(app, "build.gradle.kts")];
    const before = watched.map((path) => readFileSync(path, "utf8"));
    assert.throws(() => patchTauriAndroidProject({ root }), /theme does not match the supported template/);
    assert.deepEqual(watched.map((path) => readFileSync(path, "utf8")), before);
  });
});
