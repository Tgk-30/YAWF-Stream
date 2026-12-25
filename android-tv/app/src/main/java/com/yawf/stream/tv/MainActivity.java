package com.yawf.stream.tv;

import android.annotation.SuppressLint;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.text.InputType;
import android.text.format.DateUtils;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewParent;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;
import androidx.annotation.OptIn;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.common.TrackSelectionParameters;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector;
import androidx.media3.ui.PlayerView;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewStartUpConfig;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@UnstableApi
public final class MainActivity extends ComponentActivity {
    private static final String SERVER_URL = "server_url";
    private static final long PROGRESS_INTERVAL_MS = 5_000;
    // Several presses of Rewind become one request, and a server that never
    // finishes must not leave the picture waiting for good.
    private static final long JUMP_SETTLE_MS = 700;
    private static final long JUMP_TIMEOUT_MS = 75_000;
    // Only a stuck renderer or a page without the hook takes this long; the
    // page answers at once and closes its dialog afterwards.
    private static final long BACK_HOOK_TIMEOUT_MS = 1_500;
    private static final String TV_BACK_SCRIPT =
        "(() => typeof window.__yawfTVBack === 'function' && window.__yawfTVBack() === true)()";
    private static final String TV_EDIT_SCRIPT =
        "(() => typeof window.__yawfTVEdit === 'function' ? window.__yawfTVEdit() : false)()";

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final WebStartupGate webStartupGate = new WebStartupGate();
    private final WebViewSession webViewSession = new WebViewSession();
    private final ExecutorService webStartupExecutor = Executors.newSingleThreadExecutor(
        runnable -> new Thread(runnable, "yawf-webview-startup")
    );
    private FrameLayout root;
    private WebView webView;
    private WebPageLoad webPageLoad;
    private long backRequest;
    private long activeWebViewSessionId;
    private PlayerView playerView;
    private ExoPlayer player;
    /** The same player in title time, or null while the source is the whole title. */
    private TitlePlayer titlePlayer;
    private View jumpStatus;
    private TextView jumpStatusText;
    private long jumpTargetMs;
    private String serverBase;
    private boolean closingPlayer;
    // A single failed page load fires several callbacks. Only the first one
    // should swap in the recovery screen.
    private boolean showingConnectionError;
    private boolean webViewFocusableBeforePlayer;
    private boolean webViewFocusableInTouchModeBeforePlayer;
    private int webViewDescendantFocusabilityBeforePlayer = ViewGroup.FOCUS_AFTER_DESCENDANTS;
    private boolean webViewFocusSuppressedForPlayer;
    // A paired phone's volume and mute for the native player. Each new
    // playback starts at full volume, like a new ExoPlayer.
    private float playerVolume = 1f;
    private boolean playerMuted;

    private final Runnable progressReporter = new Runnable() {
        @Override
        public void run() {
            if (player == null) return;
            reportProgress();
            mainHandler.postDelayed(this, PROGRESS_INTERVAL_MS);
        }
    };
    private final Runnable askPageToJump = () -> dispatchJump(jumpTargetMs / 1_000.0);
    private final Runnable giveUpJump = () -> {
        dispatchJump(null);
        jumpFailed();
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(
            WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON |
                WindowManager.LayoutParams.FLAG_FULLSCREEN
        );
        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.yawf_background));
        setContentView(root);
        getOnBackPressedDispatcher().addCallback(
            this,
            new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() {
                    if (player != null) {
                        releasePlayer(true);
                        return;
                    }
                    if (webView != null) {
                        askPageToHandleBack(this);
                        return;
                    }
                    leaveApp(this);
                }
            }
        );

        serverBase = getPreferences(MODE_PRIVATE).getString(SERVER_URL, null);
        if (serverBase == null) {
            showServerSetup();
            applyWebStartupDecision(webStartupGate.beginStartup());
        } else {
            applyWebStartupDecision(webStartupGate.requestWebApp());
        }
    }

    /**
     * Back first closes an open dialog in the page (the way Escape does), and
     * only then goes back in history or leaves the app. A page that is still
     * loading, or an older server without the hook, never answers or answers
     * false, so the usual Back runs after a short wait.
     */
    private void askPageToHandleBack(OnBackPressedCallback callback) {
        final WebView view = webView;
        final long sessionId = activeWebViewSessionId;
        final long request = ++backRequest;
        final Runnable fallback = () -> {
            if (backRequest != request) return;
            backRequest++;
            defaultBack(view, sessionId, callback);
        };
        mainHandler.postDelayed(fallback, BACK_HOOK_TIMEOUT_MS);
        try {
            view.evaluateJavascript(TV_BACK_SCRIPT, result -> {
                if (backRequest != request) return;
                backRequest++;
                mainHandler.removeCallbacks(fallback);
                if ("true".equals(result)) return;
                defaultBack(view, sessionId, callback);
            });
        } catch (RuntimeException error) {
            mainHandler.removeCallbacks(fallback);
            fallback.run();
        }
    }

    /**
     * Android opens its keyboard as soon as a page field takes focus, and the
     * next D-pad presses then type into it. The page holds the keyboard back
     * while the remote only moves onto a field; Select asks the page whether
     * such a field is focused, and if so the page makes it typeable and the
     * keyboard opens here. The key itself still reaches the page.
     *
     * Activity.dispatchKeyEvent is public framework API. Lint flags this
     * override only because androidx.core's ComponentActivity marks its own
     * override of it as internal to the library.
     */
    @SuppressLint("RestrictedApi")
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (
            event.getAction() == KeyEvent.ACTION_DOWN &&
                event.getRepeatCount() == 0 &&
                isSelectKey(event.getKeyCode()) &&
                player == null
        ) {
            openKeyboardIfPageAsks(event.getKeyCode() == KeyEvent.KEYCODE_DPAD_CENTER);
        }
        return super.dispatchKeyEvent(event);
    }

    private static boolean isSelectKey(int keyCode) {
        return keyCode == KeyEvent.KEYCODE_DPAD_CENTER ||
            keyCode == KeyEvent.KEYCODE_ENTER ||
            keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER;
    }

    /**
     * Asks the page what Select on its focused control means. "true": a text
     * field the remote held, so open the keyboard. "select": a combobox
     * picking its active option. The WebView drops the D-pad's centre key on
     * a text field, so that one is sent on as Enter; a keyboard's Enter has
     * already reached the page.
     */
    private void openKeyboardIfPageAsks(boolean centerKey) {
        final WebView view = webView;
        if (view == null || !view.hasFocus()) return;
        final long sessionId = activeWebViewSessionId;
        try {
            view.evaluateJavascript(TV_EDIT_SCRIPT, result -> {
                if (!acceptsWebViewCallback(view, sessionId)) return;
                if ("true".equals(result)) {
                    InputMethodManager input = getSystemService(InputMethodManager.class);
                    if (input != null) input.showSoftInput(view, InputMethodManager.SHOW_IMPLICIT);
                } else if (centerKey && "\"select\"".equals(result)) {
                    view.dispatchKeyEvent(new KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ENTER));
                    view.dispatchKeyEvent(new KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ENTER));
                }
            });
        } catch (RuntimeException ignored) {
            // A renderer that is going away has no field to type into.
        }
    }

    private void defaultBack(WebView view, long sessionId, OnBackPressedCallback callback) {
        if (acceptsWebViewCallback(view, sessionId) && view.canGoBack()) {
            view.goBack();
            return;
        }
        if (webView != null && webView != view) return;
        leaveApp(callback);
    }

    /** Newer Android versions keep the app alive here, and Back has to work in
     *  it again when it is reopened. */
    private void leaveApp(OnBackPressedCallback callback) {
        callback.setEnabled(false);
        getOnBackPressedDispatcher().onBackPressed();
        callback.setEnabled(true);
    }

    private void createWebApp() {
        createWebApp(true);
    }

    @SuppressLint({"SetJavaScriptEnabled", "JavascriptInterface"})
    private void createWebApp(boolean retryAllowed) {
        releasePlayer(false);
        destroyCurrentWebView();
        root.removeAllViews();
        showingConnectionError = false;
        webView = new WebView(this);
        final long sessionId = webViewSession.open();
        activeWebViewSessionId = sessionId;
        webView.setBackgroundColor(getColor(R.color.yawf_background));

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setSupportMultipleWindows(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setUserAgentString(
            settings.getUserAgentString() + " YAWFStreamTV/" + BuildConfig.VERSION_NAME
        );

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(webView, false);

        webView.addJavascriptInterface(new TVBridge(), "YawfAndroidTV");
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(
                WebView view,
                WebResourceRequest request
            ) {
                if (!acceptsWebViewCallback(view, sessionId)) return true;
                String target = request.getUrl().toString();
                if (ServerAddress.sameOrigin(serverBase, target)) return false;
                if (!ServerAddress.isHttpOrHttps(target)) {
                    Toast.makeText(
                        MainActivity.this,
                        "This link type is not supported.",
                        Toast.LENGTH_SHORT
                    ).show();
                    return true;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()));
                } catch (RuntimeException error) {
                    Toast.makeText(
                        MainActivity.this,
                        "No app can open this link.",
                        Toast.LENGTH_SHORT
                    ).show();
                }
                return true;
            }

            @Override
            public void onReceivedError(
                WebView view,
                WebResourceRequest request,
                WebResourceError error
            ) {
                if (!acceptsWebViewCallback(view, sessionId)) return;
                if (
                    !ConnectionFailure.blocksApp(
                        request.isForMainFrame(),
                        serverBase,
                        request.getUrl().toString()
                    )
                ) {
                    return;
                }
                showConnectionError(
                    view,
                    sessionId,
                    getString(R.string.server_unreachable_copy, serverBase)
                );
            }

            @Override
            public void onReceivedHttpError(
                WebView view,
                WebResourceRequest request,
                WebResourceResponse response
            ) {
                if (!acceptsWebViewCallback(view, sessionId)) return;
                if (
                    !ConnectionFailure.blocksApp(
                        request.isForMainFrame(),
                        serverBase,
                        request.getUrl().toString()
                    ) ||
                    !ConnectionFailure.isFatalHttpStatus(response.getStatusCode())
                ) {
                    return;
                }
                showConnectionError(
                    view,
                    sessionId,
                    getString(
                        R.string.server_unreachable_status,
                        serverBase,
                        response.getStatusCode()
                    )
                );
            }
        });

        root.addView(
            webView,
            new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        );
        FrameLayout loading = addWebPageLoadingOverlay();
        webView.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        webPageLoad = new WebPageLoad(webView, sessionId, loading, retryAllowed);
        // Match the service worker's native TV document exception. All other
        // requests, including browser /tv and hashed assets, retain their policy.
        webView.loadUrl(serverBase + "/tv?native_tv=1");
        webPageLoad.start();
    }

    private final class WebPageLoad {
        final WebView view;
        final long sessionId;
        final FrameLayout loading;
        final WebPageStartup attempt;

        WebPageLoad(WebView view, long sessionId, FrameLayout loading, boolean retryAllowed) {
            this.view = view;
            this.sessionId = sessionId;
            this.loading = loading;
            this.attempt = new WebPageStartup(retryAllowed);
        }

        void start() {
            long now = SystemClock.uptimeMillis();
            // Arm this independently of evaluateJavascript. A stuck renderer
            // might never call back, even if the HTTP response already arrived.
            mainHandler.postAtTime(this::timeout, this, now + WebPageStartup.ATTEMPT_TIMEOUT_MS);
            mainHandler.postAtTime(this::probe, this, now);
        }

        boolean active() {
            return webPageLoad == this && !showingConnectionError && acceptsWebViewCallback(view, sessionId);
        }

        void probeAgain() {
            mainHandler.postAtTime(this::probe, this, SystemClock.uptimeMillis() + WebPageStartup.PROBE_INTERVAL_MS);
        }

        void probe() {
            if (!active()) return;
            if (!ServerAddress.sameOrigin(serverBase, view.getUrl())) {
                probeAgain();
                return;
            }
            try {
                view.evaluateJavascript(WebPageStartup.PAGE_READY_SCRIPT, result -> {
                    if (!active()) return;
                    if ("true".equals(result) && ServerAddress.sameOrigin(serverBase, view.getUrl()) && attempt.ready()) {
                        cancelWebPageLoad();
                        root.removeView(loading);
                        view.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
                        view.requestFocus();
                    } else {
                        probeAgain();
                    }
                });
            } catch (RuntimeException error) {
                // Leave the independent timeout armed if the provider cannot
                // evaluate this document yet.
                if (active()) probeAgain();
            }
        }

        void timeout() {
            if (!active()) return;
            switch (attempt.timeout()) {
                case RETRY:
                    createWebApp(false);
                    break;
                case SHOW_ERROR:
                    showConnectionError(
                        view,
                        sessionId,
                        R.string.web_page_timeout_title,
                        getString(R.string.web_page_timeout_copy)
                    );
                    break;
                case IGNORE:
                    break;
            }
        }
    }

    private void cancelWebPageLoad() {
        WebPageLoad load = webPageLoad;
        webPageLoad = null;
        if (load == null) return;
        load.attempt.cancel();
        mainHandler.removeCallbacksAndMessages(load);
    }

    private FrameLayout addWebPageLoadingOverlay() {
        FrameLayout overlay = new FrameLayout(this);
        overlay.setBackgroundColor(getColor(R.color.yawf_background));
        overlay.setClickable(true);
        LinearLayout panel = nativeStatusPanel();
        panel.addView(
            nativeStatusText(R.string.web_page_loading_title, 30, R.color.yawf_text),
            matchWidth(dp(58))
        );
        panel.addView(
            nativeStatusText(R.string.web_page_loading_copy, 18, R.color.yawf_muted),
            matchWidth(ViewGroup.LayoutParams.WRAP_CONTENT)
        );
        Button change = nativeStatusButton(R.string.change_server);
        change.setOnClickListener(view -> showServerSetup());
        LinearLayout.LayoutParams changeParams = matchWidth(dp(64));
        changeParams.topMargin = dp(24);
        panel.addView(change, changeParams);
        addNativeStatusPanel(overlay, panel);
        root.addView(overlay, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));
        change.requestFocus();
        return overlay;
    }

    /**
     * Replaces the WebView with a recovery screen. Without this the app sits on
     * the WebView's own error page, Back exits because the failed load left no
     * history to go back to, and the next launch reloads the same dead address.
     */
    private void showConnectionError(
        WebView failedView,
        long sessionId,
        String message
    ) {
        showConnectionError(failedView, sessionId, R.string.server_unreachable_title, message);
    }

    private void showConnectionError(
        WebView failedView,
        long sessionId,
        int titleRes,
        String message
    ) {
        if (!acceptsWebViewCallback(failedView, sessionId)) return;
        if (showingConnectionError) return;
        showingConnectionError = true;
        cancelWebPageLoad();
        // The WebView is mid-callback here, so tear it down on the next loop.
        mainHandler.post(() -> {
            if (!acceptsWebViewCallback(failedView, sessionId)) return;
            releasePlayer(false);
            destroyCurrentWebView();
            root.removeAllViews();

            LinearLayout panel = new LinearLayout(this);
            panel.setOrientation(LinearLayout.VERTICAL);
            panel.setGravity(Gravity.CENTER_HORIZONTAL);
            int horizontal = dp(56);
            int vertical = dp(36);
            panel.setPadding(horizontal, vertical, horizontal, vertical);
            FrameLayout.LayoutParams panelParams = new FrameLayout.LayoutParams(
                Math.min(getResources().getDisplayMetrics().widthPixels - dp(80), dp(760)),
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER
            );

            TextView title = new TextView(this);
            title.setText(titleRes);
            title.setTextColor(getColor(R.color.yawf_text));
            title.setTextSize(30);
            title.setGravity(Gravity.CENTER);
            panel.addView(title, matchWidth(dp(58)));

            TextView copy = new TextView(this);
            copy.setText(message);
            copy.setTextColor(getColor(R.color.yawf_muted));
            copy.setTextSize(18);
            copy.setGravity(Gravity.CENTER);
            panel.addView(copy, matchWidth(ViewGroup.LayoutParams.WRAP_CONTENT));

            Button retry = nativeStatusButton(R.string.try_again);
            retry.setOnClickListener(view -> requestWebApp());
            LinearLayout.LayoutParams retryParams = matchWidth(dp(64));
            retryParams.topMargin = dp(24);
            panel.addView(retry, retryParams);

            Button change = nativeStatusButton(R.string.change_server);
            change.setOnClickListener(view -> showServerSetup());
            LinearLayout.LayoutParams changeParams = matchWidth(dp(64));
            changeParams.topMargin = dp(12);
            panel.addView(change, changeParams);

            root.addView(panel, panelParams);
            retry.requestFocus();
        });
    }

    private void showServerSetup() {
        webStartupGate.cancelWebApp();
        showingConnectionError = false;
        releasePlayer(false);
        destroyCurrentWebView();
        root.removeAllViews();

        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setGravity(Gravity.CENTER_HORIZONTAL);
        int horizontal = dp(56);
        int vertical = dp(36);
        panel.setPadding(horizontal, vertical, horizontal, vertical);
        FrameLayout.LayoutParams panelParams = new FrameLayout.LayoutParams(
            Math.min(getResources().getDisplayMetrics().widthPixels - dp(80), dp(760)),
            ViewGroup.LayoutParams.WRAP_CONTENT,
            Gravity.CENTER
        );

        TextView title = new TextView(this);
        title.setText(R.string.server_setup_title);
        title.setTextColor(getColor(R.color.yawf_text));
        title.setTextSize(30);
        title.setGravity(Gravity.CENTER);
        panel.addView(title, matchWidth(dp(58)));

        TextView copy = new TextView(this);
        copy.setText(R.string.server_setup_copy);
        copy.setTextColor(getColor(R.color.yawf_muted));
        copy.setTextSize(18);
        copy.setGravity(Gravity.CENTER);
        panel.addView(copy, matchWidth(dp(96)));

        EditText address = new EditText(this);
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setSingleLine(true);
        address.setImeOptions(EditorInfo.IME_ACTION_GO);
        address.setText(serverBase == null ? "" : serverBase);
        address.setHint(R.string.server_url_hint);
        address.setTextColor(getColor(R.color.yawf_text));
        address.setHintTextColor(getColor(R.color.yawf_muted));
        address.setTextSize(20);
        address.setPadding(dp(18), dp(14), dp(18), dp(14));
        panel.addView(address, matchWidth(dp(72)));

        TextView error = new TextView(this);
        error.setTextColor(getColor(R.color.yawf_gold));
        error.setTextSize(16);
        error.setVisibility(View.GONE);
        error.setPadding(0, dp(12), 0, dp(8));
        panel.addView(error, matchWidth(ViewGroup.LayoutParams.WRAP_CONTENT));

        Button connect = nativeStatusButton(R.string.connect);
        address.setOnKeyListener((view, keyCode, event) -> {
            if (
                keyCode == KeyEvent.KEYCODE_DPAD_DOWN &&
                event.getAction() == KeyEvent.ACTION_DOWN
            ) {
                connect.requestFocus();
                return true;
            }
            return false;
        });
        connect.setOnClickListener(view -> {
            String normalized = ServerAddress.normalize(address.getText().toString());
            if (normalized == null) {
                error.setText(R.string.server_url_error);
                error.setVisibility(View.VISIBLE);
                address.requestFocus();
                return;
            }
            serverBase = normalized;
            getPreferences(MODE_PRIVATE)
                .edit()
                .putString(SERVER_URL, normalized)
                .apply();
            // Otherwise the keyboard stays over the loading page and its button.
            InputMethodManager input = getSystemService(InputMethodManager.class);
            if (input != null) input.hideSoftInputFromWindow(view.getWindowToken(), 0);
            requestWebApp();
        });
        // The tick on the TV's keyboard connects. A real keyboard's Enter comes
        // here twice, when pressed and when released.
        address.setOnEditorActionListener((view, action, event) -> {
            if (event == null || event.getAction() == KeyEvent.ACTION_DOWN) connect.performClick();
            return true;
        });
        LinearLayout.LayoutParams connectParams = matchWidth(dp(64));
        connectParams.topMargin = dp(12);
        panel.addView(connect, connectParams);

        // The Menu key is the only way back here once a server is saved, and no
        // remote advertises that, so say it on screen.
        TextView hint = new TextView(this);
        hint.setText(R.string.server_setup_hint);
        hint.setTextColor(getColor(R.color.yawf_muted));
        hint.setTextSize(14);
        hint.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams hintParams = matchWidth(ViewGroup.LayoutParams.WRAP_CONTENT);
        hintParams.topMargin = dp(20);
        panel.addView(hint, hintParams);

        root.addView(panel, panelParams);
        address.requestFocus();
    }

    private void requestWebApp() {
        applyWebStartupDecision(webStartupGate.requestWebApp());
    }

    private void applyWebStartupDecision(WebStartupGate.Decision decision) {
        if (isFinishing() || isDestroyed()) return;
        switch (decision.presentation) {
            case LOADING:
                showWebStartupLoading();
                break;
            case WEB_APP:
                createWebApp();
                break;
            case ERROR:
                showWebStartupError();
                break;
            case NONE:
                break;
        }
        if (decision.startStartup) {
            startWebViewAsync(decision.startupId);
        }
    }

    @OptIn(markerClass = WebViewCompat.ExperimentalAsyncStartUp.class)
    private void startWebViewAsync(long startupId) {
        Executor guardedExecutor = command -> {
            try {
                webStartupExecutor.execute(() -> {
                    try {
                        command.run();
                    } catch (Throwable error) {
                        notifyWebStartupFailed(startupId);
                    }
                });
            } catch (RuntimeException error) {
                notifyWebStartupFailed(startupId);
            }
        };
        try {
            WebViewStartUpConfig config = new WebViewStartUpConfig.Builder(guardedExecutor)
                .build();
            WebViewCompat.startUpWebView(
                getApplicationContext(),
                config,
                result -> applyWebStartupDecision(webStartupGate.startupReady(startupId))
            );
        } catch (RuntimeException | LinkageError error) {
            applyWebStartupDecision(webStartupGate.startupFailed(startupId));
        }
    }

    private void notifyWebStartupFailed(long startupId) {
        mainHandler.post(
            () -> applyWebStartupDecision(webStartupGate.startupFailed(startupId))
        );
    }

    private void showWebStartupLoading() {
        releasePlayer(false);
        destroyCurrentWebView();
        root.removeAllViews();

        LinearLayout panel = nativeStatusPanel();
        panel.addView(
            nativeStatusText(R.string.web_startup_loading_title, 30, R.color.yawf_text),
            matchWidth(dp(58))
        );
        panel.addView(
            nativeStatusText(R.string.web_startup_loading_copy, 18, R.color.yawf_muted),
            matchWidth(ViewGroup.LayoutParams.WRAP_CONTENT)
        );

        Button change = nativeStatusButton(R.string.change_server);
        change.setOnClickListener(view -> showServerSetup());
        LinearLayout.LayoutParams changeParams = matchWidth(dp(64));
        changeParams.topMargin = dp(24);
        panel.addView(change, changeParams);
        addNativeStatusPanel(panel);
        change.requestFocus();
    }

    private void showWebStartupError() {
        releasePlayer(false);
        destroyCurrentWebView();
        root.removeAllViews();

        LinearLayout panel = nativeStatusPanel();
        panel.addView(
            nativeStatusText(R.string.web_startup_error_title, 30, R.color.yawf_text),
            matchWidth(dp(58))
        );
        panel.addView(
            nativeStatusText(R.string.web_startup_error_copy, 18, R.color.yawf_muted),
            matchWidth(ViewGroup.LayoutParams.WRAP_CONTENT)
        );

        Button retry = nativeStatusButton(R.string.try_again);
        retry.setOnClickListener(view -> requestWebApp());
        LinearLayout.LayoutParams retryParams = matchWidth(dp(64));
        retryParams.topMargin = dp(24);
        panel.addView(retry, retryParams);

        Button change = nativeStatusButton(R.string.change_server);
        change.setOnClickListener(view -> showServerSetup());
        LinearLayout.LayoutParams changeParams = matchWidth(dp(64));
        changeParams.topMargin = dp(12);
        panel.addView(change, changeParams);
        addNativeStatusPanel(panel);
        retry.requestFocus();
    }

    private LinearLayout nativeStatusPanel() {
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setGravity(Gravity.CENTER_HORIZONTAL);
        panel.setPadding(dp(56), dp(36), dp(56), dp(36));
        return panel;
    }

    private TextView nativeStatusText(int text, int size, int color) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextColor(getColor(color));
        view.setTextSize(size);
        view.setGravity(Gravity.CENTER);
        return view;
    }

    /**
     * Every native button on the TV. The platform default only lightens a gray
     * button slightly when it has focus, which is hard to see from across a
     * room, so the focused one turns the brand cyan with dark text.
     */
    private Button nativeStatusButton(int text) {
        Button button = new Button(this);
        button.setText(text);
        button.setTextSize(20);
        button.setAllCaps(false);
        int[][] states = {
            {android.R.attr.state_focused},
            {android.R.attr.state_pressed},
            {},
        };
        int focusedBackground = getColor(R.color.yawf_cyan);
        button.setBackgroundTintList(new ColorStateList(
            states,
            new int[] {focusedBackground, focusedBackground, getColor(R.color.yawf_surface_raised)}
        ));
        int focusedText = getColor(R.color.yawf_background);
        button.setTextColor(new ColorStateList(
            states,
            new int[] {focusedText, focusedText, getColor(R.color.yawf_text)}
        ));
        return button;
    }

    private void addNativeStatusPanel(LinearLayout panel) {
        addNativeStatusPanel(root, panel);
    }

    private void addNativeStatusPanel(FrameLayout parent, LinearLayout panel) {
        parent.addView(
            panel,
            new FrameLayout.LayoutParams(
                Math.min(getResources().getDisplayMetrics().widthPixels - dp(80), dp(760)),
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER
            )
        );
    }

    private LinearLayout.LayoutParams matchWidth(int height) {
        return new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            height
        );
    }

    private int dp(int value) {
        return Math.round(
            value * getResources().getDisplayMetrics().density
        );
    }

    private void startNativePlayback(String payload) {
        try {
            JSONObject request = new JSONObject(payload);
            String url = request.getString("url");
            if (!ServerAddress.sameOrigin(serverBase, url)) {
                throw new JSONException("Playback URL is outside the configured server.");
            }
            String contentType = nullableContentType(
                request.isNull("contentType")
                    ? null
                    : request.optString("contentType", null)
            );
            String title = boundedString(request.optString("title", ""), 240);
            String authorization = nullableHeader(
                request.isNull("authorization")
                    ? null
                    : request.optString("authorization", null)
            );
            String audioLanguage = boundedString(
                request.optString("audioLanguage", ""),
                32
            );
            String subtitleLanguage = boundedString(
                request.optString("subtitleLanguage", ""),
                32
            );
            boolean subtitlesEnabled = request.optBoolean(
                "subtitlesEnabled",
                false
            );
            double startSeconds = Math.max(
                0,
                request.optDouble("startPositionSeconds", 0)
            );
            JSONObject titleTimeline = request.optJSONObject("titleTimeline");

            // Another part of the title that is already playing keeps the
            // choices made on this TV.
            ExoPlayer previous =
                titleTimeline != null && titleTimeline.optBoolean("continued") ? player : null;
            boolean playNow = previous == null || shownPlayer().getPlayWhenReady();
            float volume = previous == null ? 1f : playerVolume;
            boolean muted = previous != null && playerMuted;
            PlaybackParameters speed = previous == null ? null : previous.getPlaybackParameters();
            TrackSelectionParameters choices =
                previous == null ? null : previous.getTrackSelectionParameters();

            releasePlayer(false);
            DefaultTrackSelector trackSelector = new DefaultTrackSelector(this);
            DefaultTrackSelector.Parameters.Builder tracks =
                trackSelector.buildUponParameters();
            if (!audioLanguage.isEmpty()) {
                tracks.setPreferredAudioLanguage(audioLanguage);
            }
            if (!subtitleLanguage.isEmpty()) {
                tracks.setPreferredTextLanguage(subtitleLanguage);
                // Subtitles in another language are no stand-in for it.
                tracks.setIgnoredTextSelectionFlags(C.SELECTION_FLAG_DEFAULT);
            }
            tracks.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, !subtitlesEnabled);
            trackSelector.setParameters(tracks);

            Map<String, String> headers = new LinkedHashMap<>();
            if (authorization != null) {
                headers.put("Authorization", authorization);
            }
            String cookie = PlaybackHeaders.cloudflareCookieHeader(
                CookieManager.getInstance().getCookie(url)
            );
            if (cookie != null) {
                headers.put("Cookie", cookie);
            }

            DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory()
                .setUserAgent("YAWF Stream Android TV/" + BuildConfig.VERSION_NAME)
                .setConnectTimeoutMs(15_000)
                .setReadTimeoutMs(30_000)
                .setAllowCrossProtocolRedirects(false)
                .setDefaultRequestProperties(headers);
            player = new ExoPlayer.Builder(this)
                .setTrackSelector(trackSelector)
                .setMediaSourceFactory(new DefaultMediaSourceFactory(http))
                .setAudioAttributes(
                    AudioAttributes.DEFAULT,
                    true
                )
                .setHandleAudioBecomingNoisy(true)
                .setWakeMode(C.WAKE_MODE_NETWORK)
                .build();
            playerVolume = volume;
            playerMuted = muted;
            player.setVolume(muted ? 0f : volume);
            if (speed != null) player.setPlaybackParameters(speed);
            if (choices != null) player.setTrackSelectionParameters(choices);
            titlePlayer = titleTimeline == null ? null : titlePlayer(player, titleTimeline);
            player.addListener(new Player.Listener() {
                private boolean wasReady;

                // The buttons first appear while Play cannot be pressed yet, so
                // focus lands on the settings gear and OK opens its menu.
                @Override
                public void onPlaybackStateChanged(int state) {
                    // The page opens the next episode, or tells a paired phone,
                    // when the film ends; not at the next 5 s report.
                    if (state == Player.STATE_ENDED) reportProgress();
                    if (state != Player.STATE_READY || wasReady || playerView == null) return;
                    wasReady = true;
                    View playPause = playerView.findViewById(
                        androidx.media3.ui.R.id.exo_play_pause
                    );
                    if (playPause != null) playPause.requestFocus();
                }

                // A paired phone shows Play or Pause; tell it at once when the
                // TV's own controls change that, not at the next 5 s report.
                @Override
                public void onPlayWhenReadyChanged(boolean playWhenReady, int reason) {
                    reportProgress();
                }

                @Override
                public void onPlayerError(PlaybackException error) {
                    releasePlayer(false);
                    JSONObject detail = new JSONObject();
                    try {
                        detail.put("message", getString(R.string.player_error));
                    } catch (JSONException ignored) {
                        // Fixed key and resource string cannot fail JSON encoding.
                    }
                    dispatchPlaybackEvent("yawf-android-tv-error", detail);
                }
            });

            playerView = new PlayerView(this);
            playerView.setBackgroundColor(Color.BLACK);
            playerView.setUseController(true);
            playerView.setControllerAutoShow(true);
            playerView.setControllerHideOnTouch(false);
            // Fading out in two steps hides Play first, which leaves the remote
            // on the subtitle button. Hide everything together instead.
            playerView.setControllerAnimationEnabled(false);
            playerView.setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING);
            playerView.setShowSubtitleButton(true);
            playerView.setKeepScreenOn(true);
            playerView.setContentDescription(
                title.isEmpty() ? getString(R.string.app_name) : title
            );
            playerView.setPlayer(shownPlayer());
            root.addView(
                playerView,
                new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
            );
            // Keep D-pad focus inside Media3 while the player is on screen. The
            // WebView remains attached for playback events but must not win focus.
            if (webView != null) {
                webViewFocusableBeforePlayer = webView.isFocusable();
                webViewFocusableInTouchModeBeforePlayer = webView.isFocusableInTouchMode();
                webViewDescendantFocusabilityBeforePlayer = webView.getDescendantFocusability();
                webViewFocusSuppressedForPlayer = true;
                webView.setFocusable(false);
                webView.setFocusableInTouchMode(false);
                webView.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
            }
            playerView.setFocusable(true);
            playerView.setFocusableInTouchMode(true);
            playerView.bringToFront();
            playerView.requestFocus();

            MediaItem.Builder mediaItem = new MediaItem.Builder()
                .setUri(Uri.parse(url));
            if (contentType != null) {
                mediaItem.setMimeType(contentType);
            }
            MediaItem item = mediaItem.build();
            if (HlsSource.handles(contentType)) {
                player.setMediaSource(HlsSource.factory(http).createMediaSource(item));
            } else {
                player.setMediaItem(item);
            }
            if (startSeconds > 0 && Double.isFinite(startSeconds)) {
                player.seekTo(Math.round(startSeconds * 1_000));
            }
            player.prepare();
            player.setPlayWhenReady(playNow);
            mainHandler.postDelayed(progressReporter, PROGRESS_INTERVAL_MS);
        } catch (JSONException | RuntimeException error) {
            releasePlayer(false);
            JSONObject detail = new JSONObject();
            try {
                detail.put("message", getString(R.string.player_error));
            } catch (JSONException ignored) {
                // Fixed key and resource string cannot fail JSON encoding.
            }
            dispatchPlaybackEvent("yawf-android-tv-error", detail);
        }
    }

    /** What the buttons on screen and a paired phone control. */
    private Player shownPlayer() {
        return titlePlayer != null ? titlePlayer : player;
    }

    private TitlePlayer titlePlayer(ExoPlayer stream, JSONObject timeline) throws JSONException {
        double offset = timeline.getDouble("offsetSeconds");
        double duration = timeline.optDouble("durationSeconds", Double.NaN);
        if (!isFinite(offset) || offset < 0) throw new JSONException("Invalid title timeline.");
        return new TitlePlayer(
            stream,
            Math.round(offset * 1_000),
            isFinite(duration) && duration > 0 ? Math.round(duration * 1_000) : C.TIME_UNSET,
            new TitlePlayer.Jumps() {
                @Override
                public void onJump(long titleMs) {
                    jumpTargetMs = titleMs;
                    showJumpStatus(titleMs);
                    mainHandler.removeCallbacks(askPageToJump);
                    mainHandler.removeCallbacks(giveUpJump);
                    mainHandler.postDelayed(askPageToJump, JUMP_SETTLE_MS);
                    mainHandler.postDelayed(giveUpJump, JUMP_TIMEOUT_MS);
                }

                @Override
                public void onJumpCancelled() {
                    clearJump();
                    dispatchJump(null);
                }
            }
        );
    }

    /** Ask the page for a stream from this point in the title, or with null
     *  take the request back. The page answers with a new play() or with
     *  the "seek-failed" command. */
    private void dispatchJump(Double titleSeconds) {
        JSONObject detail = new JSONObject();
        try {
            detail.put("positionSeconds", titleSeconds == null ? JSONObject.NULL : titleSeconds);
        } catch (JSONException ignored) {
            // A fixed key and a finite number cannot fail JSON encoding.
        }
        dispatchPlaybackEvent("yawf-android-tv-seek", detail);
    }

    private void showJumpStatus(long titleMs) {
        if (jumpStatus == null) {
            LinearLayout panel = nativeStatusPanel();
            panel.setBackgroundColor(getColor(R.color.yawf_background));
            // Wide enough to cover the row of buttons behind it.
            panel.setMinimumWidth(dp(360));
            panel.addView(new ProgressBar(this));
            jumpStatusText = nativeStatusText(R.string.player_jump, 24, R.color.yawf_text);
            jumpStatusText.setPadding(0, dp(16), 0, 0);
            panel.addView(jumpStatusText);
            jumpStatus = panel;
            root.addView(panel, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER
            ));
        }
        jumpStatusText.setText(
            getString(R.string.player_jump, DateUtils.formatElapsedTime((titleMs + 500) / 1_000))
        );
    }

    private void clearJump() {
        mainHandler.removeCallbacks(askPageToJump);
        mainHandler.removeCallbacks(giveUpJump);
        if (jumpStatus != null) root.removeView(jumpStatus);
        jumpStatus = null;
        jumpStatusText = null;
    }

    private void jumpFailed() {
        clearJump();
        if (titlePlayer == null || !titlePlayer.isJumping()) return;
        titlePlayer.jumpFailed();
        Toast.makeText(this, R.string.player_jump_failed, Toast.LENGTH_LONG).show();
    }

    private void reportProgress() {
        // The stream waiting behind a jump is not where the person is.
        if (titlePlayer != null && titlePlayer.isJumping()) return;
        dispatchPlaybackEvent("yawf-android-tv-progress", playbackProgress());
    }

    private static String boundedString(String value, int maxLength) {
        if (value == null) return "";
        String trimmed = value.trim();
        return trimmed.length() <= maxLength
            ? trimmed
            : trimmed.substring(0, maxLength);
    }

    private static String nullableHeader(String value) throws JSONException {
        if (value == null || value.isEmpty()) return null;
        if (
            value.length() > 4_096 ||
            value.indexOf('\r') >= 0 ||
            value.indexOf('\n') >= 0 ||
            !value.startsWith("Bearer ")
        ) {
            throw new JSONException("Invalid playback authorization.");
        }
        return value;
    }

    private static String nullableContentType(String value) throws JSONException {
        try {
            return PlaybackContentType.normalize(value);
        } catch (IllegalArgumentException error) {
            throw new JSONException("Invalid playback content type.");
        }
    }

    private JSONObject playbackProgress() {
        JSONObject detail = new JSONObject();
        ExoPlayer current = player;
        try {
            long position = current == null ? 0 : Math.max(0, current.getCurrentPosition());
            long duration = current == null ? C.TIME_UNSET : current.getDuration();
            detail.put("positionSeconds", position / 1_000.0);
            detail.put("playing", current != null && current.getPlayWhenReady()
                && current.getPlaybackState() != Player.STATE_ENDED);
            detail.put("volume", (double) playerVolume);
            detail.put("muted", playerMuted);
            if (duration == C.TIME_UNSET || duration < 0) {
                detail.put("durationSeconds", JSONObject.NULL);
            } else {
                detail.put("durationSeconds", duration / 1_000.0);
            }
        } catch (JSONException ignored) {
            // Fixed keys and numeric values cannot fail JSON encoding.
        }
        return detail;
    }

    private void applyRemoteControl(String payload) {
        ExoPlayer current = player;
        if (current == null || closingPlayer) return;
        JSONObject command;
        try {
            command = new JSONObject(payload);
        } catch (JSONException error) {
            return;
        }
        double value = command.optDouble("value", Double.NaN);
        Player shown = shownPlayer();
        switch (command.optString("type", "")) {
            case "play":
                shown.play();
                break;
            case "pause":
                shown.pause();
                break;
            case "seek-relative":
                if (!isFinite(value)) return;
                shown.seekTo(Math.max(0, shown.getCurrentPosition() + Math.round(value * 1_000)));
                break;
            case "seek-absolute":
                if (!isFinite(value)) return;
                long target = Math.max(0, Math.round(value * 1_000));
                if (titlePlayer != null) titlePlayer.seekInStream(target);
                else current.seekTo(target);
                break;
            case "title-duration":
                if (!isFinite(value) || value <= 0 || titlePlayer == null) return;
                titlePlayer.setTitleDurationMs(Math.round(value * 1_000));
                return;
            case "seek-failed":
                jumpFailed();
                return;
            case "volume":
                if (!isFinite(value)) return;
                playerVolume = (float) Math.min(1, Math.max(0, value));
                if (playerVolume > 0) playerMuted = false;
                break;
            case "mute":
                playerMuted = command.optBoolean("value", false);
                break;
            default:
                return;
        }
        current.setVolume(playerMuted ? 0f : playerVolume);
        reportProgress();
    }

    private static boolean isFinite(double value) {
        return !Double.isNaN(value) && !Double.isInfinite(value);
    }

    private void releasePlayer(boolean notifyWeb) {
        if (closingPlayer) return;
        closingPlayer = true;
        JSONObject progress = playbackProgress();
        mainHandler.removeCallbacks(progressReporter);
        clearJump();
        titlePlayer = null;
        if (playerView != null) {
            playerView.setPlayer(null);
            root.removeView(playerView);
            playerView = null;
        }
        if (webViewFocusSuppressedForPlayer && webView != null) {
            webView.setFocusable(webViewFocusableBeforePlayer);
            webView.setFocusableInTouchMode(webViewFocusableInTouchModeBeforePlayer);
            webView.setDescendantFocusability(webViewDescendantFocusabilityBeforePlayer);
            webView.requestFocus();
        }
        webViewFocusSuppressedForPlayer = false;
        if (player != null) {
            player.release();
            player = null;
        }
        closingPlayer = false;
        if (notifyWeb) {
            dispatchPlaybackEvent("yawf-android-tv-closed", progress);
        }
    }

    private void dispatchPlaybackEvent(String name, JSONObject detail) {
        if (webView == null) return;
        String script =
            "window.dispatchEvent(new CustomEvent(" +
                JSONObject.quote(name) +
                ",{detail:" +
                detail.toString() +
                "}));";
        webView.evaluateJavascript(script, null);
    }

    private boolean acceptsWebViewCallback(WebView view, long sessionId) {
        return view != null &&
            view == webView &&
            webViewSession.isActive(sessionId);
    }

    /**
     * Invalidates callbacks first, detaches the current WebView from Android's
     * view hierarchy, and only then destroys it. No caller may retain the old
     * instance after this method returns.
     */
    private void destroyCurrentWebView() {
        cancelWebPageLoad();
        WebView current = webView;
        long sessionId = activeWebViewSessionId;
        webView = null;
        activeWebViewSessionId = 0;
        webViewSession.close(sessionId);
        if (current == null) return;

        ViewParent parent = current.getParent();
        if (parent instanceof ViewGroup) {
            ((ViewGroup) parent).removeView(current);
        }
        current.stopLoading();
        current.removeJavascriptInterface("YawfAndroidTV");
        current.destroy();
    }

    @Override
    public boolean onKeyUp(int keyCode, KeyEvent event) {
        if (
            player == null &&
            (keyCode == KeyEvent.KEYCODE_MENU ||
                keyCode == KeyEvent.KEYCODE_SETTINGS)
        ) {
            showServerSetup();
            return true;
        }
        return super.onKeyUp(keyCode, event);
    }

    @Override
    protected void onPause() {
        super.onPause();
        mainHandler.removeCallbacks(progressReporter);
        // The shown player also forgets that a jump was to go on playing.
        if (player != null) shownPlayer().pause();
        if (webStartupGate.isReady()) CookieManager.getInstance().flush();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (player != null) {
            mainHandler.removeCallbacks(progressReporter);
            mainHandler.postDelayed(progressReporter, PROGRESS_INTERVAL_MS);
        }
    }

    @Override
    protected void onDestroy() {
        webStartupGate.closeAndShutdown(webStartupExecutor);
        releasePlayer(false);
        destroyCurrentWebView();
        super.onDestroy();
    }

    private final class TVBridge {
        @JavascriptInterface
        public void play(String payload) {
            if (payload == null || payload.length() > 16_384) {
                mainHandler.post(() -> {
                    JSONObject detail = new JSONObject();
                    try {
                        detail.put("message", getString(R.string.player_error));
                    } catch (JSONException ignored) {
                        // Fixed key and resource string cannot fail JSON encoding.
                    }
                    dispatchPlaybackEvent("yawf-android-tv-error", detail);
                });
                return;
            }
            mainHandler.post(() -> startNativePlayback(payload));
        }

        @JavascriptInterface
        public void stop() {
            mainHandler.post(() -> releasePlayer(true));
        }

        /** A paired phone's play, pause, seek, volume and mute, sent on by the
         *  page. Ignored while nothing is playing. */
        @JavascriptInterface
        public void control(String payload) {
            if (payload == null || payload.length() > 256) return;
            mainHandler.post(() -> applyRemoteControl(payload));
        }
    }
}
