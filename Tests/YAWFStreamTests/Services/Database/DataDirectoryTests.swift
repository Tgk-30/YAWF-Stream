import Testing
import Foundation
@testable import YAWFStream

/// A file manager whose moves always fail, for the "cannot migrate" path.
private final class FailingMoveFileManager: FileManager, @unchecked Sendable {
    override func moveItem(at srcURL: URL, to dstURL: URL) throws {
        throw CocoaError(.fileWriteNoPermission)
    }
}

@Suite("DatabaseManager data directory")
struct DataDirectoryTests {
    private func makeAppSupport() throws -> URL {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("yawf-data-dir-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        return root
    }

    @Test("A new install uses the YAWF Stream folder")
    func newInstall() throws {
        let appSupport = try makeAppSupport()
        defer { try? FileManager.default.removeItem(at: appSupport) }

        let directory = try DatabaseManager.dataDirectory(in: appSupport)

        #expect(directory.lastPathComponent == "YAWFStream")
        #expect(FileManager.default.fileExists(atPath: directory.path))
        #expect(!FileManager.default.fileExists(atPath: appSupport.appendingPathComponent("DebridStreamer").path))
    }

    @Test("A library saved before the rename is moved to the new folder")
    func movesPreRenameLibrary() throws {
        let appSupport = try makeAppSupport()
        defer { try? FileManager.default.removeItem(at: appSupport) }
        let old = appSupport.appendingPathComponent("DebridStreamer", isDirectory: true)
        try FileManager.default.createDirectory(at: old, withIntermediateDirectories: true)
        try Data("library".utf8).write(to: old.appendingPathComponent("db.sqlite"))

        let directory = try DatabaseManager.dataDirectory(in: appSupport)

        #expect(directory.lastPathComponent == "YAWFStream")
        #expect(try Data(contentsOf: directory.appendingPathComponent("db.sqlite")) == Data("library".utf8))
        #expect(!FileManager.default.fileExists(atPath: old.path))
    }

    @Test("An existing YAWF Stream folder wins and the old one is left alone")
    func currentFolderWins() throws {
        let appSupport = try makeAppSupport()
        defer { try? FileManager.default.removeItem(at: appSupport) }
        let old = appSupport.appendingPathComponent("DebridStreamer", isDirectory: true)
        let current = appSupport.appendingPathComponent("YAWFStream", isDirectory: true)
        try FileManager.default.createDirectory(at: old, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: current, withIntermediateDirectories: true)
        try Data("old".utf8).write(to: old.appendingPathComponent("db.sqlite"))
        try Data("current".utf8).write(to: current.appendingPathComponent("db.sqlite"))

        let directory = try DatabaseManager.dataDirectory(in: appSupport)

        #expect(directory == current)
        #expect(try Data(contentsOf: current.appendingPathComponent("db.sqlite")) == Data("current".utf8))
        #expect(try Data(contentsOf: old.appendingPathComponent("db.sqlite")) == Data("old".utf8))
    }

    @Test("If the old folder cannot be moved, it keeps being used")
    func keepsOldFolderWhenMoveFails() throws {
        let appSupport = try makeAppSupport()
        defer { try? FileManager.default.removeItem(at: appSupport) }
        let old = appSupport.appendingPathComponent("DebridStreamer", isDirectory: true)
        try FileManager.default.createDirectory(at: old, withIntermediateDirectories: true)
        try Data("library".utf8).write(to: old.appendingPathComponent("db.sqlite"))

        let directory = try DatabaseManager.dataDirectory(in: appSupport, fileManager: FailingMoveFileManager())

        #expect(directory.standardizedFileURL == old.standardizedFileURL)
        #expect(try Data(contentsOf: old.appendingPathComponent("db.sqlite")) == Data("library".utf8))
        #expect(!FileManager.default.fileExists(atPath: appSupport.appendingPathComponent("YAWFStream").path))
    }
}
