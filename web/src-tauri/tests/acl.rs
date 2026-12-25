use tauri::utils::{
    acl::{capability::Capability, RemoteUrlPattern},
    platform::Target,
};

#[test]
fn follow_mode_capability_covers_dynamic_server_ports() {
    let capability: serde_json::Value =
        serde_json::from_str(include_str!("../capabilities/remote.json")).unwrap();
    let patterns = capability["remote"]["urls"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_str().unwrap().parse::<RemoteUrlPattern>().unwrap())
        .collect::<Vec<_>>();

    for url in [
        "http://127.0.0.1:43110/",
        "http://192.168.1.5:43110/",
        "https://stream.example.com/",
        "https://stream.example.com:8443/",
    ] {
        let parsed = url.parse().unwrap();
        assert!(
            patterns.iter().any(|pattern| pattern.test(&parsed)),
            "follow-mode capability did not match {url}",
        );
    }
}

#[test]
fn follow_mode_does_not_expose_the_legacy_unvalidated_player_loader() {
    let permissions = include_str!("../permissions/remote-desktop-commands.toml");
    let allowed = permissions
        .lines()
        .map(str::trim)
        .filter_map(|line| line.strip_prefix('"')?.strip_suffix("\","))
        .collect::<Vec<_>>();

    assert!(!allowed.contains(&"player_load"));
    assert!(allowed.contains(&"player_command"));
}

#[test]
fn follow_mode_cannot_write_or_delete_files_of_its_choice_or_add_addresses() {
    let remote = include_str!("../permissions/remote-desktop-commands.toml");
    for command in [
        "download_",
        "downloads_",
        "transcode_",
        "allow_own_address",
        "keychain_",
    ] {
        assert!(!remote.contains(&format!("\"{command}")), "{command}");
    }
    // It names neither a folder nor a file that exists (SEC-021).
    assert!(remote.contains("\"save_to_downloads\""));
}

#[test]
fn only_the_bundled_pages_may_add_their_own_addresses() {
    for (capability, permission, commands) in [
        (
            include_str!("../capabilities/default.json"),
            "desktop-commands",
            include_str!("../permissions/desktop-commands.toml"),
        ),
        (
            include_str!("../capabilities/mobile.json"),
            "mobile-commands",
            include_str!("../permissions/mobile-commands.toml"),
        ),
    ] {
        let capability: serde_json::Value = serde_json::from_str(capability).unwrap();
        assert!(capability.get("remote").is_none());
        let permissions = capability["permissions"].as_array().unwrap();
        assert!(permissions.iter().any(|entry| entry == permission));
        assert!(commands.contains("\"allow_own_address\""));
        // The fixed rules keep to the usual ports.
        let http = permissions
            .iter()
            .find(|entry| entry["identifier"] == "http:default")
            .unwrap();
        assert_eq!(
            http["allow"],
            serde_json::json!([{ "url": "https://**" }, { "url": "http://**" }])
        );
    }
}

#[test]
fn mobile_capability_matches_the_explicit_main_window() {
    let capability: serde_json::Value =
        serde_json::from_str(include_str!("../capabilities/mobile.json")).unwrap();
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();

    assert_eq!(config["app"]["windows"][0]["label"], "main");
    assert_eq!(capability["windows"][0], "main");
    assert!(capability["platforms"]
        .as_array()
        .unwrap()
        .iter()
        .any(|platform| platform == "android"));
    assert!(capability["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .any(|permission| permission == "mobile-commands"));
    assert!(capability["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .any(|permission| permission["identifier"] == "http:default"));
}

#[test]
fn mobile_capability_does_not_grant_desktop_player_handoffs() {
    let permissions = include_str!("../permissions/mobile-commands.toml");
    let allowed = permissions
        .lines()
        .map(str::trim)
        .filter_map(|line| line.strip_prefix('"')?.strip_suffix("\","))
        .collect::<Vec<_>>();

    assert!(!allowed.contains(&"open_in_external_player"));
    assert!(!allowed.contains(&"mpv_play"));
}

#[test]
fn android_external_player_capability_is_local_main_window_only() {
    let capability: serde_json::Value =
        serde_json::from_str(include_str!("../capabilities/android-external-player.json")).unwrap();

    assert_eq!(capability["identifier"], "android-external-player");
    assert_eq!(capability["local"], true);
    assert_eq!(capability["windows"], serde_json::json!(["main"]));
    assert_eq!(capability["platforms"], serde_json::json!(["android"]));
    assert_eq!(
        capability["permissions"],
        serde_json::json!(["android-external-player-command"])
    );
    assert!(capability.get("remote").is_none());
}

#[test]
fn android_external_player_permission_grants_only_the_validated_chooser() {
    let permission = include_str!("../permissions/android-external-player.toml");
    let allowed = permission
        .lines()
        .map(str::trim)
        .find_map(|line| {
            line.strip_prefix("commands.allow = [\"")?
                .strip_suffix("\"]")
        })
        .unwrap();

    assert_eq!(allowed, "mobile_open_external_player");
    assert!(!include_str!("../permissions/mobile-commands.toml")
        .contains("mobile_open_external_player"));
    assert!(!include_str!("../permissions/remote-desktop-commands.toml")
        .contains("mobile_open_external_player"));
}

#[test]
fn android_remote_safe_area_capability_is_remote_android_main_only() {
    let source = include_str!("../capabilities/android-remote-safe-area.json");
    let capability: serde_json::Value = serde_json::from_str(source).unwrap();
    let resolved: Capability = serde_json::from_str(source).unwrap();

    assert_eq!(capability["identifier"], "android-remote-safe-area");
    assert_eq!(capability["local"], false);
    assert_eq!(capability["windows"], serde_json::json!(["main"]));
    assert!(capability.get("webviews").is_none());
    assert_eq!(capability["platforms"], serde_json::json!(["android"]));
    assert_eq!(
        capability["permissions"],
        serde_json::json!(["android-remote-safe-area-command"])
    );
    assert_eq!(
        capability["remote"]["urls"],
        serde_json::json!(["https://*:*", "http://*:*"])
    );

    assert!(resolved.is_active(&Target::Android));
    for target in [Target::Ios, Target::Linux, Target::MacOS, Target::Windows] {
        assert!(
            !resolved.is_active(&target),
            "capability active on {target}"
        );
    }
}

#[test]
fn android_remote_safe_area_patterns_allow_only_http_and_https_hosts() {
    let capability: serde_json::Value = serde_json::from_str(include_str!(
        "../capabilities/android-remote-safe-area.json"
    ))
    .unwrap();
    let patterns = capability["remote"]["urls"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_str().unwrap().parse::<RemoteUrlPattern>().unwrap())
        .collect::<Vec<_>>();

    for url in [
        "http://localhost:43110/",
        "https://localhost/",
        "http://127.0.0.1:43110/",
        "http://10.0.2.2:43110/",
        "http://192.168.1.5:43110/",
        "https://stream.example.com/",
        "https://stream.example.com:8443/",
    ] {
        let parsed = url.parse().unwrap();
        assert!(
            patterns.iter().any(|pattern| pattern.test(&parsed)),
            "remote safe-area capability did not match {url}",
        );
    }

    for url in [
        "tauri://localhost/",
        "file:///tmp/index.html",
        "ftp://stream.example.com/video",
        "ws://stream.example.com/socket",
        "wss://stream.example.com/socket",
        "data:text/plain,hello",
    ] {
        let parsed = url.parse().unwrap();
        assert!(
            patterns.iter().all(|pattern| !pattern.test(&parsed)),
            "remote safe-area capability unexpectedly matched {url}",
        );
    }
}

#[test]
fn android_remote_safe_area_permission_grants_only_the_numeric_getter() {
    let permission = include_str!("../permissions/android-remote-safe-area.toml");
    let allowed = permission
        .lines()
        .map(str::trim)
        .find_map(|line| {
            line.strip_prefix("commands.allow = [\"")?
                .strip_suffix("\"]")
        })
        .unwrap();

    assert_eq!(permission.matches("[[permission]]").count(), 1);
    assert_eq!(permission.matches("commands.allow").count(), 1);
    assert_eq!(allowed, "mobile_safe_area_insets");
    assert!(!permission.contains("commands.deny"));
    assert!(!permission.contains("[[scope"));
    assert!(!permission.contains("plugin:"));
}

#[test]
fn android_remote_safe_area_does_not_expand_the_local_chooser() {
    let remote: serde_json::Value = serde_json::from_str(include_str!(
        "../capabilities/android-remote-safe-area.json"
    ))
    .unwrap();
    let chooser: serde_json::Value =
        serde_json::from_str(include_str!("../capabilities/android-external-player.json")).unwrap();

    assert_eq!(chooser["local"], true);
    assert!(chooser.get("remote").is_none());
    assert_eq!(chooser["windows"], serde_json::json!(["main"]));
    assert_eq!(chooser["platforms"], serde_json::json!(["android"]));
    assert_eq!(
        chooser["permissions"],
        serde_json::json!(["android-external-player-command"])
    );
    assert_ne!(remote["permissions"], chooser["permissions"]);
    assert!(
        !include_str!("../permissions/android-remote-safe-area.toml")
            .contains("mobile_open_external_player")
    );
}

#[test]
fn android_chooser_clears_pending_java_exceptions_without_exposing_details() {
    let source = include_str!("../src/mobile_external_player.rs");

    assert!(source.contains("env.exception_check()"));
    assert!(source.contains("env.exception_clear()"));
    assert!(!source.contains("exception_describe"));
}

#[test]
fn mobile_build_injects_an_authoritative_webview_marker() {
    let source = include_str!("../src/lib.rs");

    assert!(source.contains(
        "#[cfg(mobile)]\n    let builder = builder.append_invoke_initialization_script("
    ));
    assert!(source
        .contains(";Object.defineProperty(window, '__YAWF_TAURI_MOBILE__', { value: true });"));
}

#[test]
fn android_build_injects_a_platform_specific_webview_marker() {
    let source = include_str!("../src/lib.rs");
    let marker = ";Object.defineProperty(window, '__YAWF_TAURI_ANDROID__', { value: true });";
    let marker_offset = source.find(marker).expect("Android marker is missing");
    let marker_prefix = &source[..marker_offset];
    let cfg_offset = marker_prefix
        .rfind("#[cfg(")
        .expect("Android marker has no target guard");

    assert_eq!(
        marker_prefix[cfg_offset..].lines().next(),
        Some("#[cfg(target_os = \"android\")]")
    );
    assert_eq!(source.matches(marker).count(), 1);
}

#[test]
fn android_updater_dialog_is_local_only_and_has_no_remote_grant() {
    let local: serde_json::Value =
        serde_json::from_str(include_str!("../capabilities/android-local-updater.json")).unwrap();
    assert_eq!(local["local"], true);
    assert!(local.get("remote").is_none());
    assert_eq!(local["platforms"], serde_json::json!(["android"]));
    assert_eq!(local["windows"], serde_json::json!(["main"]));
    assert_eq!(
        local["permissions"],
        serde_json::json!(["android-update-dialog-command"])
    );
    assert!(include_str!("../permissions/android-update-dialog.toml")
        .contains("commands.allow = [\"mobile_check_android_updates\"]"));
    for remote in [
        include_str!("../capabilities/remote.json"),
        include_str!("../capabilities/android-remote-safe-area.json"),
    ] {
        assert!(!remote.contains("android-update-dialog-command"));
    }
}
