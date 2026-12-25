import Foundation
import Security

/// Abstraction for storing and retrieving sensitive values.
protocol SecretStore: Sendable {
    func setSecret(_ secret: String, for key: String) async throws
    func getSecret(for key: String) async throws -> String?
    func deleteSecret(for key: String) async throws
}

/// Errors for secret storage operations.
enum SecretStoreError: LocalizedError, Equatable {
    case unexpectedStatus(OSStatus, operation: String)
    case invalidSecretData

    var errorDescription: String? {
        switch self {
        case .unexpectedStatus(let status, let operation):
            return "Keychain \(operation) failed with status \(status)"
        case .invalidSecretData:
            return "Stored secret data is invalid"
        }
    }
}

/// Keychain-backed implementation for storing app secrets.
actor KeychainSecretStore: SecretStore {
    static let defaultServiceName = "com.tgk30.yawfstream.credentials"
    /// Where builds from before the YAWF Stream rename kept credentials. A
    /// secret found only there is moved to the current service when it is read.
    static let preRenameDefaultServiceName = "com.debridstreamer.credentials"

    private let serviceName: String
    private let preRenameServiceName: String?

    /// The app's credential store, which also reads credentials saved before the rename.
    init() {
        self.serviceName = Self.defaultServiceName
        self.preRenameServiceName = Self.preRenameDefaultServiceName
    }

    init(serviceName: String, preRenameServiceName: String? = nil) {
        self.serviceName = serviceName
        self.preRenameServiceName = preRenameServiceName
    }

    func setSecret(_ secret: String, for key: String) async throws {
        try write(secret, for: key, service: serviceName)
        if let preRenameServiceName {
            // A stale copy is harmless (the current service is read first), so
            // failing to remove it must not fail the write.
            try? delete(key, service: preRenameServiceName)
        }
    }

    func getSecret(for key: String) async throws -> String? {
        if let current = try read(key, service: serviceName) {
            return current
        }
        guard let preRenameServiceName,
              let saved = try read(key, service: preRenameServiceName) else {
            return nil
        }
        do {
            try write(saved, for: key, service: serviceName)
            try delete(key, service: preRenameServiceName)
        } catch {
            // Keep the old copy, which this read still finds next time.
        }
        return saved
    }

    func deleteSecret(for key: String) async throws {
        try delete(key, service: serviceName)
        if let preRenameServiceName {
            try delete(key, service: preRenameServiceName)
        }
    }

    private func write(_ secret: String, for key: String, service: String) throws {
        let encoded = Data(secret.utf8)
        let query = baseQuery(for: key, service: service)
        let update: [String: Any] = [kSecValueData as String: encoded]

        let updateStatus = SecItemUpdate(query as CFDictionary, update as CFDictionary)
        if updateStatus == errSecSuccess {
            return
        }
        if updateStatus != errSecItemNotFound {
            throw SecretStoreError.unexpectedStatus(updateStatus, operation: "update")
        }

        var addQuery = query
        addQuery[kSecValueData as String] = encoded
        // Explicitly scope freshly-added bearer tokens: only readable while the
        // device is unlocked, and never synced to iCloud Keychain. These attributes
        // are applied on the ADD path only because SecItemUpdate cannot mutate them
        // and baseQuery() is reused for update/read/delete (which must stay broad
        // enough to match pre-existing items).
        addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        addQuery[kSecAttrSynchronizable as String] = false
        let addStatus = SecItemAdd(addQuery as CFDictionary, nil)
        guard addStatus == errSecSuccess else {
            throw SecretStoreError.unexpectedStatus(addStatus, operation: "add")
        }
    }

    private func read(_ key: String, service: String) throws -> String? {
        var query = baseQuery(for: key, service: service)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne

        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)

        if status == errSecItemNotFound {
            return nil
        }
        guard status == errSecSuccess else {
            throw SecretStoreError.unexpectedStatus(status, operation: "read")
        }
        guard let data = result as? Data, let secret = String(data: data, encoding: .utf8) else {
            throw SecretStoreError.invalidSecretData
        }
        return secret
    }

    private func delete(_ key: String, service: String) throws {
        let status = SecItemDelete(baseQuery(for: key, service: service) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw SecretStoreError.unexpectedStatus(status, operation: "delete")
        }
    }

    private func baseQuery(for key: String, service: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key
        ]
    }
}

/// Shared conventions for serializing secret references in persistent stores.
enum SecretReference {
    static let keychainPrefix = "keychain:"

    static func encode(key: String) -> String {
        "\(keychainPrefix)\(key)"
    }

    static func decode(_ storedValue: String) -> String? {
        guard storedValue.hasPrefix(keychainPrefix) else { return nil }
        return String(storedValue.dropFirst(keychainPrefix.count))
    }
}

/// Canonical key names for secrets.
enum SecretKey {
    static func setting(_ key: String) -> String {
        "settings.\(key)"
    }

    static func debridToken(service: DebridServiceType) -> String {
        "debrid.\(service.rawValue)"
    }
}
